import { SERVER_EVENT_TYPE, eventTypeLiterals } from "../../common/event-types.js"
import { QuestionAnswerSchema } from "../schema-fields.js"
import { Schema } from "effect"
import { event, eventUsage, sessionEvent } from "../../common/schema.js"
import { InteractionSchema, AgentResultSchema } from "../interaction.js"
import { ChatUpdateSchema } from "../communication-schema.js"
import type { ChatServerEvent } from "../schema.js"
import { MESSAGE_CLOSURE } from "./text.js"
import { PROVIDER_COST, type EventUsage } from "../../common/event-fields.js"

export const RUN_CAUSE = {
  questionAnswer: "question_answer",
  agentResult: "agent_result",
  interaction: "interaction",
  update: "update",
  automation: "automation"
} as const
export const AUTOMATION_PROMPT = { own: "own", delegated: "delegated" } as const
export const SESSION_NAME = { unnamed: "unnamed", named: "named" } as const
export const RUN_USAGE = { unmetered: "unmetered", metered: "metered" } as const
export const CONTEXT_SIZE = { unmeasured: "unmeasured", measured: "measured" } as const
export const TOKEN_USAGE_SCOPE = { run: "run", tool: "tool" } as const
export const RUN_ACTIVITY_TARGET = { run: "run", calls: "calls" } as const

export const CHAT_RUN_ERROR_CODE = {
  contextLengthExceeded: "context_length_exceeded",
  rateLimited: "rate_limited",
  providerAuth: "provider_auth",
  providerUnavailable: "provider_unavailable",
  providerError: "provider_error",
  requestInvalid: "request_invalid",
  modelUnavailable: "model_unavailable",
  toolPersistenceFailed: "tool_persistence_failed",
  runInterrupted: "run_interrupted",
  runnerError: "runner_error"
} as const
export type ChatRunErrorCode = (typeof CHAT_RUN_ERROR_CODE)[keyof typeof CHAT_RUN_ERROR_CODE]
export const ChatRunErrorCodeSchema = Schema.Literals(Object.values(CHAT_RUN_ERROR_CODE))

export const TRANSIENT_RUN_ERROR_CODES = [
  CHAT_RUN_ERROR_CODE.providerUnavailable,
  CHAT_RUN_ERROR_CODE.rateLimited,
  CHAT_RUN_ERROR_CODE.runInterrupted
] as const satisfies ReadonlyArray<ChatRunErrorCode>
export type TransientRunErrorCode = (typeof TRANSIENT_RUN_ERROR_CODES)[number]

const LASTING_RUN_ERROR_CODES = [
  CHAT_RUN_ERROR_CODE.modelUnavailable,
  CHAT_RUN_ERROR_CODE.providerAuth,
  CHAT_RUN_ERROR_CODE.requestInvalid
] as const satisfies ReadonlyArray<ChatRunErrorCode>
type LastingRunErrorCode = (typeof LASTING_RUN_ERROR_CODES)[number]

export const isLastingRunError = (code: string | null | undefined): code is LastingRunErrorCode =>
  LASTING_RUN_ERROR_CODES.some((lasting) => lasting === code)

const AutomationPromptSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_PROMPT.own), text: Schema.String }),
  Schema.Struct({ kind: Schema.Literal(AUTOMATION_PROMPT.delegated) })
])

const ContextSizeSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(CONTEXT_SIZE.unmeasured) }),
  Schema.Struct({ kind: Schema.Literal(CONTEXT_SIZE.measured), input_tokens: Schema.Number })
])

const RunCauseSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal(RUN_CAUSE.questionAnswer),
    question_id: QuestionAnswerSchema.fields.question_id
  }),
  Schema.Struct({ kind: Schema.Literal(RUN_CAUSE.agentResult), agent_result: AgentResultSchema }),
  Schema.Struct({ kind: Schema.Literal(RUN_CAUSE.interaction), interaction: InteractionSchema }),
  Schema.Struct({ kind: Schema.Literal(RUN_CAUSE.update), update: ChatUpdateSchema }),
  Schema.Struct({
    kind: Schema.Literal(RUN_CAUSE.automation),
    task_id: Schema.String,
    name: Schema.String,
    prompt: AutomationPromptSchema,
    context_mode: Schema.Literals(["fresh", "continue", "fork"] as const)
  })
])

const SessionNameSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(SESSION_NAME.unnamed) }),
  Schema.Struct({ kind: Schema.Literal(SESSION_NAME.named), name: Schema.String })
])

const RunUsageSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_USAGE.unmetered) }),
  Schema.Struct({ kind: Schema.Literal(RUN_USAGE.metered), usage: eventUsage })
])

const RunActivityTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal(RUN_ACTIVITY_TARGET.run) }),
  Schema.Struct({
    kind: Schema.Literal(RUN_ACTIVITY_TARGET.calls),
    tool_call_ids: Schema.Array(Schema.String)
  })
])

export const RunStartedEventSchema = sessionEvent(SERVER_EVENT_TYPE.runStarted, Schema.String, {
  run_id: Schema.String,
  causes: Schema.Array(RunCauseSchema),
  turn_id: Schema.NonEmptyString
})

export const SessionUpdatedEventSchema = sessionEvent(
  SERVER_EVENT_TYPE.sessionUpdated,
  Schema.String,
  { name: SessionNameSchema }
)

export const RunFinishedEventSchema = event(SERVER_EVENT_TYPE.runFinished, {
  run_id: Schema.String,
  turn_id: Schema.NonEmptyString,
  usage: RunUsageSchema,
  context: ContextSizeSchema,
  message_count: Schema.Number
})

export const RunCancelledEventSchema = event(SERVER_EVENT_TYPE.runCancelled, {
  run_id: Schema.String,
  turn_id: Schema.NonEmptyString
})

export const RunErrorEventSchema = event(SERVER_EVENT_TYPE.runError, {
  run_id: Schema.String,
  turn_id: Schema.NonEmptyString,
  message: Schema.String,
  code: ChatRunErrorCodeSchema
})

export const TokenUsageEventSchema = event(SERVER_EVENT_TYPE.tokenUsage, {
  run_id: Schema.String,
  usage: eventUsage,
  context: ContextSizeSchema,
  message_count: Schema.Number,
  scope: Schema.Literals(Object.values(TOKEN_USAGE_SCOPE))
})

export const RunActivityEventSchema = event(SERVER_EVENT_TYPE.runActivity, {
  run_id: Schema.NonEmptyString,
  target: RunActivityTargetSchema,
  description: Schema.String.check(Schema.isMaxLength(160))
})

export const ThinkingEventSchema = event(SERVER_EVENT_TYPE.thinking, {
  status: Schema.String,
  run_id: Schema.String
})

export const InputTakenEventSchema = event(SERVER_EVENT_TYPE.inputTaken, { run_id: Schema.String })

export const StreamRetryEventSchema = event(SERVER_EVENT_TYPE.streamRetry, {
  run_id: Schema.String,
  attempt: Schema.Int,
  max_attempts: Schema.Int
})

export const ModelResponseResetEventSchema = event(SERVER_EVENT_TYPE.modelResponseReset, {
  message_ids: Schema.Array(Schema.String),
  tool_call_ids: Schema.Array(Schema.String)
})

export const FinalTextSupersededEventSchema = event(SERVER_EVENT_TYPE.finalTextSuperseded, {
  run_id: Schema.String,
  message_ids: Schema.Array(Schema.String),
  state: Schema.Literals(["retrying", "replaced"] as const)
})

export const runLifecycleEventSchemas = [
  RunStartedEventSchema,
  SessionUpdatedEventSchema,
  RunFinishedEventSchema,
  RunCancelledEventSchema,
  RunErrorEventSchema,
  TokenUsageEventSchema,
  ThinkingEventSchema,
  RunActivityEventSchema,
  StreamRetryEventSchema,
  InputTakenEventSchema,
  ModelResponseResetEventSchema,
  FinalTextSupersededEventSchema
] as const

export const runTerminalEventSchemas = [
  RunFinishedEventSchema,
  RunErrorEventSchema,
  RunCancelledEventSchema
] as const

export type AutomationPrompt = typeof AutomationPromptSchema.Type
export type RunCause = typeof RunCauseSchema.Type
export type SessionName = typeof SessionNameSchema.Type
export type RunUsage = typeof RunUsageSchema.Type
export type ContextSize = typeof ContextSizeSchema.Type
export type TokenUsageScope = (typeof TOKEN_USAGE_SCOPE)[keyof typeof TOKEN_USAGE_SCOPE]
export type RunActivityTarget = typeof RunActivityTargetSchema.Type
export type RunStartedEvent = typeof RunStartedEventSchema.Type
export type SessionUpdatedEvent = typeof SessionUpdatedEventSchema.Type
export type RunFinishedEvent = typeof RunFinishedEventSchema.Type
export type RunCancelledEvent = typeof RunCancelledEventSchema.Type
export type RunErrorEvent = typeof RunErrorEventSchema.Type
export type TokenUsageEvent = typeof TokenUsageEventSchema.Type
export type RunActivityEvent = typeof RunActivityEventSchema.Type
export type ThinkingEvent = typeof ThinkingEventSchema.Type
export type InputTakenEvent = typeof InputTakenEventSchema.Type
export type StreamRetryEvent = typeof StreamRetryEventSchema.Type
export type ModelResponseResetEvent = typeof ModelResponseResetEventSchema.Type
export type FinalTextSupersededEvent = typeof FinalTextSupersededEventSchema.Type
export type RunLifecycleEvent = (typeof runLifecycleEventSchemas)[number]["Type"]
export type RunTerminalEvent = (typeof runTerminalEventSchemas)[number]["Type"]

const tokenUsageScopes: ReadonlySet<unknown> = new Set<TokenUsageScope>(
  Object.values(TOKEN_USAGE_SCOPE)
)

export const isTokenUsageScope = (value: unknown): value is TokenUsageScope =>
  tokenUsageScopes.has(value)

export const contextSize = (inputTokens: number | null | undefined): ContextSize =>
  inputTokens === undefined || inputTokens === null
    ? { kind: CONTEXT_SIZE.unmeasured }
    : { kind: CONTEXT_SIZE.measured, input_tokens: inputTokens }

export const contextUsage = (counts: {
  readonly prompt: number
  readonly completion: number
  readonly cache_read: number
  readonly cache_write: number
}): EventUsage => ({
  ...counts,
  total: counts.prompt + counts.completion + counts.cache_read + counts.cache_write,
  cost: { kind: PROVIDER_COST.unreported }
})

const runTerminalEventTypes = eventTypeLiterals(runTerminalEventSchemas)

export const isRunTerminalEvent = <Event extends { readonly type: string }>(
  event: Event
): event is Extract<Event, { readonly type: RunTerminalEvent["type"] }> =>
  runTerminalEventTypes.has(event.type)

export const endsReadingMessage = (event: ChatServerEvent): boolean =>
  isRunTerminalEvent(event) ||
  event.type === SERVER_EVENT_TYPE.toolCallStart ||
  event.type === SERVER_EVENT_TYPE.textMessageStart ||
  event.type === SERVER_EVENT_TYPE.textMessageContent ||
  (event.type === SERVER_EVENT_TYPE.reasoningMessageContent && event.delta.trim().length > 0) ||
  (event.type === SERVER_EVENT_TYPE.reasoningMessageEnd &&
    event.closure.kind === MESSAGE_CLOSURE.complete &&
    event.closure.content.trim().length > 0)
