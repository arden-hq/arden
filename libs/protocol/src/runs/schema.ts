import { Schema } from "effect"
import { CONTEXT_SIZE } from "../chat/events/run.js"
import { ChatProjectionEventSchema } from "../chat/schema.js"
import type { EventUsage, ProviderCost } from "../common/event-fields.js"
import {
  IsoDateTimeStringSchema,
  NonNegativeIntSchema,
  PositiveIntSchema,
  ProviderCostSchema,
  withExtras
} from "../common/schema.js"
import { RunCursorPageNextSchema } from "./list-options.js"
import { RunMemoryContextSchema } from "./memory.js"
import {
  CREDIT_BALANCE,
  LOCAL_INSTRUCTION_STATUS,
  PLAN_CREDITS,
  PLAN_LIMIT_REACHED,
  PLAN_NAME,
  RUN_CLIENT,
  RUN_EVENTS_SEEN,
  RUN_FAILURE,
  RUN_MODEL,
  RUN_REASONING,
  RUN_RESULT,
  RUN_STOP_REASON,
  RUN_TRACE
} from "./run-states.js"
import { ACTIVE_RUN_STATUSES, RUN_STATUS, TERMINAL_RUN_STATUSES } from "./status.js"

export type { ProviderCost }
export type RunUsage = EventUsage

const NonNegativeNumberSchema = Schema.Number.check(Schema.isGreaterThanOrEqualTo(0))
const IdentifierSchema = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(1_024))

const ContextSizeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONTEXT_SIZE.unmeasured) }),
  Schema.Struct({ kind: Schema.Literal(CONTEXT_SIZE.measured), input_tokens: NonNegativeIntSchema })
])

export const RunUsageSchema = withExtras({
  prompt: NonNegativeIntSchema,
  completion: NonNegativeIntSchema,
  total: NonNegativeIntSchema,
  cache_read: NonNegativeIntSchema,
  cache_write: NonNegativeIntSchema,
  cost: ProviderCostSchema
})

const RunTerminalResultSchema = withExtras({
  text: Schema.String,
  data: Schema.Json,
  usage: RunUsageSchema,
  duration_ms: NonNegativeIntSchema,
  tool_time_ms: NonNegativeIntSchema,
  steps: NonNegativeIntSchema,
  context: ContextSizeSchema
})

const RunErrorSchema = withExtras({
  code: IdentifierSchema,
  message: Schema.String
})

const localInstructionPlace = { root: Schema.String, path: Schema.String, scope: Schema.String }

const RunLocalInstructionSourceSchema = Schema.Union([
  withExtras({
    ...localInstructionPlace,
    status: Schema.Literals([LOCAL_INSTRUCTION_STATUS.loaded, LOCAL_INSTRUCTION_STATUS.truncated]),
    digest: Schema.String
  }),
  withExtras({
    ...localInstructionPlace,
    status: Schema.Literals([LOCAL_INSTRUCTION_STATUS.empty, LOCAL_INSTRUCTION_STATUS.unreadable])
  })
])

const RunEventsSeenSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_EVENTS_SEEN.none) }),
  Schema.Struct({ kind: Schema.Literal(RUN_EVENTS_SEEN.through), sequence: NonNegativeIntSchema })
])

const RunModelSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_MODEL.unrecorded) }),
  Schema.Struct({ kind: Schema.Literal(RUN_MODEL.model), model_id: IdentifierSchema })
])

const RunReasoningSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_REASONING.default) }),
  Schema.Struct({ kind: Schema.Literal(RUN_REASONING.effort), effort: IdentifierSchema })
])

const RunClientSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_CLIENT.none) }),
  Schema.Struct({ kind: Schema.Literal(RUN_CLIENT.client), client_id: IdentifierSchema })
])

const runDetailFields = {
  version: Schema.Literal(1),
  run_id: IdentifierSchema,
  session_id: IdentifierSchema,
  turn_id: IdentifierSchema,
  started_at: IsoDateTimeStringSchema,
  updated_at: IsoDateTimeStringSchema,
  events: RunEventsSeenSchema,
  model: RunModelSchema,
  reasoning: RunReasoningSchema,
  client: RunClientSchema,
  local_instructions: Schema.Array(RunLocalInstructionSourceSchema),
  memory_context: Schema.Array(RunMemoryContextSchema)
}

const RunStopReasonSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_STOP_REASON.unstated) }),
  Schema.Struct({ kind: Schema.Literal(RUN_STOP_REASON.stated), reason: Schema.String })
])

const RunResultStateSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_RESULT.none) }),
  Schema.Struct({ kind: Schema.Literal(RUN_RESULT.on_time), result: RunTerminalResultSchema }),
  Schema.Struct({
    kind: Schema.Literal(RUN_RESULT.late),
    result: RunTerminalResultSchema,
    at: IsoDateTimeStringSchema
  })
])

const RunFailureSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_FAILURE.none) }),
  withExtras({
    kind: Schema.Literal(RUN_FAILURE.failed),
    code: IdentifierSchema,
    message: Schema.String
  })
])

const ActiveRunDetailSchema = withExtras({
  ...runDetailFields,
  status: Schema.Literals(ACTIVE_RUN_STATUSES)
})

const EndedRunDetailSchema = withExtras({
  ...runDetailFields,
  status: Schema.Literals(TERMINAL_RUN_STATUSES),
  ended_at: IsoDateTimeStringSchema,
  stop_reason: RunStopReasonSchema,
  result: RunResultStateSchema,
  failure: RunFailureSchema
}).check(
  Schema.makeFilter((run) => {
    const issues: Array<Schema.FilterIssue> = []
    if (run.status !== RUN_STATUS.completed && run.result.kind === RUN_RESULT.on_time) {
      issues.push({
        path: ["result"],
        issue: "requires a late result timestamp for other terminal Runs"
      })
    }
    if (run.status === RUN_STATUS.completed && run.failure.kind === RUN_FAILURE.failed) {
      issues.push({ path: ["failure"], issue: "completed Runs cannot have an error" })
    }
    if (run.status === RUN_STATUS.error && run.failure.kind === RUN_FAILURE.none) {
      issues.push({ path: ["failure"], issue: "is required for failed Runs" })
    }
    if (run.status === RUN_STATUS.cancelled && run.failure.kind === RUN_FAILURE.failed) {
      issues.push({ path: ["failure"], issue: "cancelled Runs cannot have an error" })
    }
    return issues
  })
)

export const RunDetailSchema = Schema.Union([ActiveRunDetailSchema, EndedRunDetailSchema])

const RunEventSchema = withExtras({
  sequence: PositiveIntSchema,
  created_at: IsoDateTimeStringSchema,
  event: ChatProjectionEventSchema
})

const RunTraceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_TRACE.kept) }),
  Schema.Struct({ kind: Schema.Literal(RUN_TRACE.removed), at: IsoDateTimeStringSchema })
])

export const RunEventPageSchema = withExtras({
  run_id: IdentifierSchema,
  session_id: IdentifierSchema,
  trace: RunTraceSchema,
  events: Schema.Array(RunEventSchema),
  next_after_sequence: NonNegativeIntSchema,
  has_more: Schema.Boolean
}).check(
  Schema.makeFilter((page) => {
    const issues: Array<Schema.FilterIssue> = []
    for (const [index, ev] of page.events.entries()) {
      const previous = page.events[index - 1]
      if (previous !== undefined && ev.sequence <= previous.sequence) {
        issues.push({ path: ["events", index, "sequence"], issue: "must increase" })
      }
    }
    const last = page.events.at(-1)
    if (last !== undefined && last.sequence !== page.next_after_sequence) {
      issues.push({ path: ["next_after_sequence"], issue: "must equal the last event sequence" })
    }
    return issues
  })
)

export const RunListSchema = withExtras({
  runs: Schema.Array(
    withExtras({
      run_id: IdentifierSchema,
      session_id: IdentifierSchema,
      status: Schema.NonEmptyString,
      active: Schema.Boolean,
      started_at: Schema.NonEmptyString
    })
  ),
  next: RunCursorPageNextSchema,
  idle: Schema.Boolean
})

const PlanLimitReachedSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PLAN_LIMIT_REACHED.not_before_reset) }),
  Schema.Struct({ kind: Schema.Literal(PLAN_LIMIT_REACHED.at), at: IsoDateTimeStringSchema })
])

const PlanWindowPaceSchema = withExtras({
  limit_percent: NonNegativeNumberSchema,
  elapsed_percent: NonNegativeNumberSchema,
  on_pace_percent: NonNegativeNumberSchema,
  ahead: Schema.Boolean,
  reaches_limit: PlanLimitReachedSchema
})

const PlanWindowSchema = withExtras({
  used_percent: NonNegativeNumberSchema,
  window_seconds: PositiveIntSchema,
  resets_at: IsoDateTimeStringSchema,
  pace: PlanWindowPaceSchema
})

const PlanCreditBalanceSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CREDIT_BALANCE.unreported) }),
  Schema.Struct({ kind: Schema.Literal(CREDIT_BALANCE.reported), amount: NonNegativeNumberSchema })
])

const PlanCreditsSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PLAN_CREDITS.unreported) }),
  Schema.Struct({ kind: Schema.Literal(PLAN_CREDITS.unlimited) }),
  Schema.Struct({
    kind: Schema.Literal(PLAN_CREDITS.limited),
    available: Schema.Boolean,
    balance: PlanCreditBalanceSchema
  })
])

const PlanNameSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(PLAN_NAME.unnamed) }),
  Schema.Struct({ kind: Schema.Literal(PLAN_NAME.named), name: Schema.NonEmptyString })
])

const PlanLimitsSchema = withExtras({
  provider: Schema.NonEmptyString,
  plan: PlanNameSchema,
  windows: Schema.Array(PlanWindowSchema),
  credits: PlanCreditsSchema,
  observed_at: IsoDateTimeStringSchema
})

export const PlanLimitsReportSchema = withExtras({
  plans: Schema.Array(PlanLimitsSchema)
})

export type RunTerminalResult = typeof RunTerminalResultSchema.Type
export type RunError = typeof RunErrorSchema.Type
export type RunLocalInstructionSource = typeof RunLocalInstructionSourceSchema.Type
export type RunStopReason = typeof RunStopReasonSchema.Type
export type RunResultState = typeof RunResultStateSchema.Type
export type RunFailure = typeof RunFailureSchema.Type
export type RunEventsSeen = typeof RunEventsSeenSchema.Type
export type RunModel = typeof RunModelSchema.Type
export type RunReasoning = typeof RunReasoningSchema.Type
export type RunClient = typeof RunClientSchema.Type
export type ActiveRunDetail = typeof ActiveRunDetailSchema.Type
export type EndedRunDetail = typeof EndedRunDetailSchema.Type
export type RunDetail = typeof RunDetailSchema.Type
export type RunEvent = typeof RunEventSchema.Type
export type RunTrace = typeof RunTraceSchema.Type
export type RunEventPage = typeof RunEventPageSchema.Type
export type RunList = typeof RunListSchema.Type
export type PlanLimitReached = typeof PlanLimitReachedSchema.Type
export type PlanWindowPace = typeof PlanWindowPaceSchema.Type
export type PlanWindow = typeof PlanWindowSchema.Type
export type PlanCreditBalance = typeof PlanCreditBalanceSchema.Type
export type PlanCredits = typeof PlanCreditsSchema.Type
export type PlanName = typeof PlanNameSchema.Type
export type PlanLimits = typeof PlanLimitsSchema.Type
export type PlanLimitsReport = typeof PlanLimitsReportSchema.Type
