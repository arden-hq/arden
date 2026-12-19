import {
  addCost,
  decodeMessage,
  providerErrorCode,
  type AgentEvent,
  type ChatMessage,
  type HistoryChange,
  type Result as LoopResult
} from "@arden-hq/loop"
import { AUTOMATION_CONTEXT_MODE, type AutomationContextMode } from "@arden-hq/protocol/automations"
import {
  CHAT_RUN_ERROR_CODE,
  CHAT_SENT_FROM,
  type ChatApprovalMode,
  type ChatRunErrorCode
} from "@arden-hq/protocol/chat"
import type { ElevatedServiceTier } from "@arden-hq/protocol/models"
import { errorChain, errorMessage, failureText } from "@arden-hq/std/errors"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Cause, Effect, Result, Schedule, Schema } from "effect"
import type { PlanReading } from "../models/plan-limits.js"
import {
  CHAT_WRITE_FAILURE,
  ChatWriteError,
  ChatWriteStore,
  type ChatAutomationOrigin,
  type ChatWriteFailure,
  type ChatWriteResume
} from "../persistence/chat/store.js"
import { ChatEventStore } from "../persistence/events/store.js"
import type { JsonObject } from "../persistence/json.js"
import type { StoredRunUsage } from "../persistence/runs/stored-result.js"
import {
  TOOL_MUTATION_STALLED,
  TOOL_PERSISTENCE_FAILED,
  type ToolExecutionStore
} from "../persistence/tools/store.js"
import {
  deliveredCallIdsForAssistantAt,
  deliveredCallIdsOf
} from "../persistence/transcript/delivered-messages.js"
import {
  StoredMessageEnvelopeSchema,
  type StoredMessageEnvelope
} from "../persistence/transcript/model.js"
import { WorkStore } from "../persistence/work/store.js"
import { currentIso } from "../runtime/clock.js"
import { whileRunActive, type ToolHost, type ToolRun } from "./durable-tools.js"
import type { HelperJobs } from "./helper-jobs.js"
import { coalesceEventBatches, type ChatEventBatch } from "./loop-events.js"
import { ChatMessageError, StoredMessageDecodeError } from "./message-errors.js"
import type { RunStop } from "./run-stop.js"
import type { ChatRunner, ChatRunnerMessage } from "./runner-contract.js"

const TERMINAL_WRITE_RETRIES = 3
const TERMINAL_WRITE_BACKOFF = "50 millis"

export const isRunAlreadyTerminal = (failure: ChatWriteFailure): boolean =>
  failure instanceof ChatWriteError && failure.reason === CHAT_WRITE_FAILURE.terminal

export const persistRunTerminal = <A>(
  write: Effect.Effect<A, ChatWriteFailure>
): Effect.Effect<Result.Result<A, ChatWriteFailure>> =>
  Effect.uninterruptible(
    write.pipe(
      Effect.retry({
        times: TERMINAL_WRITE_RETRIES,
        schedule: Schedule.exponential(TERMINAL_WRITE_BACKOFF),
        while: (failure: ChatWriteFailure) =>
          failure instanceof ChatWriteError && failure.reason === CHAT_WRITE_FAILURE.storage
      }),
      Effect.result
    )
  )

export class ResultHistoryError extends Schema.TaggedError<ResultHistoryError>()(
  "ResultHistoryError",
  {
    message: Schema.String,
    cause: Schema.optionalKey(Schema.Defect())
  }
) {}

interface ResultHistoryProjectorInput {
  readonly initialMessages: ReadonlyArray<StoredMessageEnvelope>
  readonly assistantMessageId: string
  readonly assistantMessagePersisted: boolean
  readonly terminalMessageId: string
  readonly automationContextMode: AutomationContextMode | null
  readonly turnId: string
  readonly explicitMessaging?: boolean
}

interface ResultHistoryProjector {
  readonly rememberCanonical: (messages: ReadonlyArray<StoredMessageEnvelope>) => void
  readonly checkpoint: (
    messages: ReadonlyArray<ChatRunnerMessage>
  ) => Effect.Effect<ReadonlyArray<StoredMessageEnvelope>, ResultHistoryError>
  readonly checkpointAppend: (
    change: Extract<HistoryChange, { readonly kind: "append" }>
  ) => Effect.Effect<
    {
      readonly messages: ReadonlyArray<StoredMessageEnvelope>
      readonly count: number
    },
    ResultHistoryError
  >
  readonly result: (
    result: LoopResult
  ) => Effect.Effect<ReadonlyArray<StoredMessageEnvelope>, ResultHistoryError>
}

interface ProjectedMessage {
  readonly raw: ChatRunnerMessage
  readonly envelope: StoredMessageEnvelope
}

const decodeEnvelope = Schema.decodeUnknownResult(StoredMessageEnvelopeSchema)

const hasToolCalls = (message: ChatMessage): boolean =>
  message.role === ROLE.assistant &&
  ((Array.isArray(message.tool_calls) && message.tool_calls.length > 0) ||
    (Array.isArray(message.provider_tool_calls) && message.provider_tool_calls.length > 0))

const isNonEmptyString = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0

export const makeResultHistoryProjector = (
  input: ResultHistoryProjectorInput
): ResultHistoryProjector => {
  const knownCreatedAt = new Map<string, string>()
  const initialMessageIds = new Set<string>()
  const automationMessages = new Map<string, StoredMessageEnvelope>()
  const canonicalMessages = new Map<string, StoredMessageEnvelope>()
  let rootSourceId: string | null = null
  const isAutomationMessage = (messageId: string | undefined): boolean =>
    messageId !== undefined && automationMessages.has(messageId)
  const rememberCanonical = (messages: ReadonlyArray<StoredMessageEnvelope>): void => {
    for (const message of messages) {
      if (message["managed_input"] !== undefined) {
        canonicalMessages.set(message.message_id, message)
      }
    }
  }

  for (const message of input.initialMessages) {
    initialMessageIds.add(message.message_id)
    knownCreatedAt.set(message.message_id, message.created_at)
    if (message.role === ROLE.interaction && message.automation !== undefined) {
      automationMessages.set(message.message_id, message)
    }
  }
  rememberCanonical(input.initialMessages)
  let rootAssigned =
    input.assistantMessagePersisted || initialMessageIds.has(input.assistantMessageId)
  const durablePrefix =
    input.automationContextMode === AUTOMATION_CONTEXT_MODE.fresh
      ? input.initialMessages.filter((message) => message.turn_id !== input.turnId)
      : []

  let projectedBySource = new Map<string, ProjectedMessage>()
  let projectedHistory: Array<StoredMessageEnvelope> = []
  let projectedRawCount = 0
  let seenIds = new Set<string>()

  const decodeMessageEnvelope = (
    raw: ChatRunnerMessage,
    sourceId: string,
    timestamp: string,
    deliveredToolIds: ReadonlySet<string>
  ): Result.Result<StoredMessageEnvelope, ResultHistoryError> => {
    const isRootAssistant = sourceId === rootSourceId
    const messageId = isRootAssistant ? input.assistantMessageId : sourceId
    const storedAutomation = automationMessages.get(sourceId)
    const preserved = storedAutomation ?? canonicalMessages.get(sourceId)
    const privateAssistant =
      input.explicitMessaging === true &&
      raw.role === ROLE.assistant &&
      !initialMessageIds.has(sourceId)
    const deliveredForMessage =
      raw.role === ROLE.assistant && (privateAssistant || raw.private_text === true)
        ? [...deliveredToolIds]
        : []
    const candidate: Record<string, unknown> = {
      ...(preserved ?? raw),
      ...(privateAssistant ? { private_text: true } : {}),
      ...(deliveredForMessage.length > 0 ? { delivered_call_ids: deliveredForMessage } : {}),
      ...(isRootAssistant
        ? {
            message_id: input.assistantMessageId,
            client_id: input.assistantMessageId
          }
        : {})
    }
    candidate.created_at =
      knownCreatedAt.get(messageId) ??
      knownCreatedAt.get(sourceId) ??
      (typeof raw.created_at === "string" ? raw.created_at : timestamp)
    return Result.mapError(
      decodeEnvelope(candidate),
      (cause) =>
        new ResultHistoryError({
          message: "Loop history contains a message that cannot be stored as JSON",
          cause
        })
    )
  }

  const project = (
    source: ReadonlyArray<ChatRunnerMessage>,
    mode: "checkpoint" | "terminal",
    terminalText?: string
  ): Result.Result<ReadonlyArray<StoredMessageEnvelope>, ResultHistoryError> => {
    const timestamp = currentIso()
    const visible = source.filter(
      (message) => message.role !== ROLE.system || isAutomationMessage(message.message_id)
    )
    const lastIndex = visible.length - 1
    const last = visible[lastIndex]
    const terminalIndex =
      last !== undefined &&
      last.role === ROLE.assistant &&
      !hasToolCalls(last) &&
      isNonEmptyString(last.message_id) &&
      !initialMessageIds.has(last.message_id)
        ? lastIndex
        : -1

    const messages: Array<StoredMessageEnvelope> = []
    const ids = new Set<string>()
    const projected = new Map<string, ProjectedMessage>()
    for (let index = 0; index < visible.length; index += 1) {
      const raw = visible[index]
      if (raw === undefined) continue
      const sourceId = raw.message_id
      if (!isNonEmptyString(sourceId)) {
        return Result.fail(
          new ResultHistoryError({
            message: "Loop history contains a non-system message without a stable message id"
          })
        )
      }

      if (!rootAssigned && raw.role === ROLE.assistant && !initialMessageIds.has(sourceId)) {
        rootSourceId = sourceId
        rootAssigned = true
      }
      const cached = projectedBySource.get(sourceId)
      const deliveredForAssistant =
        raw.role === ROLE.assistant &&
        (input.explicitMessaging === true || raw.private_text === true)
          ? deliveredCallIdsForAssistantAt(visible, index)
          : new Set<string>()
      const needsDeliveredRefresh =
        deliveredForAssistant.size > 0 &&
        [...deliveredForAssistant].some(
          (id) => cached === undefined || !deliveredCallIdsOf(cached.envelope).has(id)
        )
      const decoded =
        cached !== undefined && cached.raw === raw && !needsDeliveredRefresh
          ? Result.succeed(cached.envelope)
          : decodeMessageEnvelope(raw, sourceId, timestamp, deliveredForAssistant)
      if (Result.isFailure(decoded)) return Result.fail(decoded.failure)
      const message = decoded.success
      if (ids.has(message.message_id)) {
        return Result.fail(
          new ResultHistoryError({ message: "Loop history contains duplicate message ids" })
        )
      }
      ids.add(message.message_id)
      knownCreatedAt.set(message.message_id, message.created_at)
      projected.set(sourceId, { raw, envelope: message })
      messages.push(message)
    }
    projectedBySource = projected

    if (terminalIndex < 0 && mode !== "checkpoint" && !ids.has(input.assistantMessageId)) {
      const messageId = rootAssigned ? input.terminalMessageId : input.assistantMessageId
      const synthetic = decodeEnvelope({
        message_id: messageId,
        client_id: messageId,
        role: ROLE.assistant,
        created_at: knownCreatedAt.get(messageId) ?? timestamp,
        content: terminalText ?? ""
      })
      if (Result.isFailure(synthetic)) {
        return Result.fail(
          new ResultHistoryError({
            message: "The terminal assistant message cannot be stored as JSON",
            cause: synthetic.failure
          })
        )
      }
      knownCreatedAt.set(synthetic.success.message_id, synthetic.success.created_at)
      messages.push(synthetic.success)
    }
    const all = [...durablePrefix, ...messages]
    if (mode === "checkpoint") {
      projectedHistory = all
      projectedRawCount = source.length
      seenIds = new Set(all.map((message) => message.message_id))
    }
    return Result.succeed(all)
  }

  const append = (
    change: Extract<HistoryChange, { readonly kind: "append" }>
  ): Result.Result<
    {
      readonly messages: ReadonlyArray<StoredMessageEnvelope>
      readonly count: number
    },
    ResultHistoryError
  > => {
    if (change.start !== projectedRawCount) {
      return Result.fail(new ResultHistoryError({ message: "Loop history append cursor changed" }))
    }
    const timestamp = currentIso()
    const added: Array<StoredMessageEnvelope> = []
    const entries: Array<{
      readonly sourceId: string
      readonly raw: ChatRunnerMessage
      readonly message: StoredMessageEnvelope
    }> = []
    const newIds = new Set<string>()
    const previousRootAssigned = rootAssigned
    const previousRootSourceId = rootSourceId
    const fail = (error: ResultHistoryError) => {
      rootAssigned = previousRootAssigned
      rootSourceId = previousRootSourceId
      return Result.fail(error)
    }
    for (let index = 0; index < change.messages.length; index += 1) {
      const raw = change.messages[index]
      if (raw === undefined || (raw.role === ROLE.system && !isAutomationMessage(raw.message_id)))
        continue
      const sourceId = raw.message_id
      if (!isNonEmptyString(sourceId)) {
        return fail(
          new ResultHistoryError({
            message: "Loop history contains a non-system message without a stable message id"
          })
        )
      }
      if (!rootAssigned && raw.role === ROLE.assistant && !initialMessageIds.has(sourceId)) {
        rootSourceId = sourceId
        rootAssigned = true
      }
      const deliveredForAssistant =
        raw.role === ROLE.assistant &&
        (input.explicitMessaging === true || raw.private_text === true)
          ? deliveredCallIdsForAssistantAt(change.messages, index)
          : new Set<string>()
      const decoded = decodeMessageEnvelope(raw, sourceId, timestamp, deliveredForAssistant)
      if (Result.isFailure(decoded)) return fail(decoded.failure)
      const message = decoded.success
      if (seenIds.has(message.message_id) || newIds.has(message.message_id)) {
        return fail(
          new ResultHistoryError({ message: "Loop history contains duplicate message ids" })
        )
      }
      newIds.add(message.message_id)
      added.push(message)
      entries.push({ sourceId, raw, message })
    }
    for (const { sourceId, raw, message } of entries) {
      seenIds.add(message.message_id)
      knownCreatedAt.set(message.message_id, message.created_at)
      projectedBySource.set(sourceId, { raw, envelope: message })
      projectedHistory.push(message)
    }
    projectedRawCount += change.messages.length
    return Result.succeed({ messages: added, count: projectedHistory.length })
  }

  const run = <Value>(projection: () => Result.Result<Value, ResultHistoryError>) =>
    Effect.suspend(() => Effect.fromResult(projection())).pipe(
      Effect.withSpan("ChatMessage.projectResultHistory")
    )

  return {
    rememberCanonical,
    checkpoint: (messages) => run(() => project(messages, "checkpoint")),
    checkpointAppend: (change) => run(() => append(change)),
    result: (result) => run(() => project(result.messages, "terminal", result.text))
  }
}

export type TaskContinuationInput = { readonly approvalMode?: ChatApprovalMode } & (
  | { readonly sessionId: string; readonly afterRunId: string }
  | { readonly itemId: string; readonly sourceId: string }
)

export interface RunHost extends ToolHost {
  readonly scheduleRunPurpose: HelperJobs["scheduleRunPurpose"]
  readonly runner: ChatRunner
  readonly planReading: (model: string) => PlanReading | undefined
  readonly continueTask: (input: TaskContinuationInput) => Effect.Effect<void>
  readonly waitForPendingMessages: (runId: string, signal: AbortSignal) => Promise<void>
}

export interface RunTotals {
  readonly prompt: number
  readonly completion: number
  readonly cacheRead: number
  readonly cacheWrite: number
  readonly cost: number | undefined
  readonly durationMs: number
  readonly toolTimeMs: number
  readonly steps: number
}

export const isInteractiveTurnTrigger = (
  messages: ReadonlyArray<StoredMessageEnvelope | ChatRunnerMessage>
): boolean => {
  const trigger = messages.findLast(
    (message) => message.role === ROLE.user || message.role === ROLE.interaction
  )
  return (
    trigger !== undefined &&
    trigger.role === ROLE.user &&
    trigger["sent_from"] !== CHAT_SENT_FROM.cli
  )
}

export const isCliTurnTrigger = (
  messages: ReadonlyArray<StoredMessageEnvelope | ChatRunnerMessage>
): boolean => {
  const trigger = messages.findLast(
    (message) => message.role === ROLE.user || message.role === ROLE.interaction
  )
  return (
    trigger !== undefined &&
    trigger.role === ROLE.user &&
    trigger["sent_from"] === CHAT_SENT_FROM.cli
  )
}

export interface ChatRun extends ToolRun {
  readonly model: string | null
  readonly reasoningEffort: string | null
  readonly serviceTier?: ElevatedServiceTier | null
  readonly approvalMode: ChatApprovalMode
  readonly outputSchema: JsonObject | null
  readonly automation: ChatAutomationOrigin | null
  readonly automationContextMode: AutomationContextMode | null
  readonly turnId: string
  readonly storedMessages: ReadonlyArray<StoredMessageEnvelope>
  readonly assistantMessageId: string
  readonly mintedMessageIds: ReadonlyArray<string>
  readonly totals?: RunTotals
  readonly interactiveSession?: boolean
  readonly interactiveChat?: boolean
  readonly explicitMessagingAllowed?: boolean
  readonly explicitMessaging?: boolean
  readonly stop: Pick<RunStop, "claimed" | "producing" | "keep">
}

export type RunServices = ChatWriteStore | ChatEventStore | ToolExecutionStore | WorkStore

export const pausedRunFailure = (
  reasons: ReadonlySet<string>
): { readonly code: ChatRunErrorCode; readonly message: string } | undefined => {
  if (reasons.has(TOOL_PERSISTENCE_FAILED)) {
    return {
      code: TOOL_PERSISTENCE_FAILED,
      message: "Durable tool execution state could not be recorded"
    }
  }
  if (reasons.has(TOOL_MUTATION_STALLED)) {
    return {
      code: "runner_error",
      message: "An earlier change in this run was approved but never ran"
    }
  }
  return undefined
}

const projectManagedInput = (message: StoredMessageEnvelope): StoredMessageEnvelope => {
  const managed = message["managed_input"]
  if (
    typeof managed !== "object" ||
    managed === null ||
    !("preview" in managed) ||
    typeof managed.preview !== "string"
  ) {
    return message
  }
  const preview = managed.preview
  const content = message.content
  if (typeof content === "string") return { ...message, content: preview }
  if (!Array.isArray(content)) return message
  let replaced = false
  const next = content.map((block) => {
    if (
      !replaced &&
      typeof block === "object" &&
      block !== null &&
      "type" in block &&
      block.type === "text" &&
      "text" in block &&
      typeof block.text === "string"
    ) {
      replaced = true
      return { ...block, text: preview }
    }
    return block
  })
  return { ...message, content: replaced ? next : [{ type: "text", text: preview }, ...next] }
}

export const toChatRunnerMessages = (
  sessionId: string,
  messages: ReadonlyArray<StoredMessageEnvelope>
): Effect.Effect<ReadonlyArray<ChatRunnerMessage>, StoredMessageDecodeError> =>
  Effect.forEach(messages, (message, index) =>
    Effect.try({
      try: () => decodeMessage({ ...projectManagedInput(message) }),
      catch: (error) => {
        const position = index + 1
        return new StoredMessageDecodeError({
          sessionId,
          messageId: message.message_id,
          position,
          message:
            `Stored message #${position} (${message.message_id}) in session ${sessionId} ` +
            `is not a valid chat message: ${decodeFailureDetail(error)}`
        })
      }
    })
  )

const decodeFailureDetail = (error: unknown): string =>
  errorMessage(error instanceof Error && error.cause instanceof Error ? error.cause : error)

export const toRunModelMessages = (
  input: Pick<ChatWriteResume, "sessionId" | "activeMessages" | "automationContextMode" | "turnId">
): Effect.Effect<ReadonlyArray<ChatRunnerMessage>, StoredMessageDecodeError> => {
  if (input.automationContextMode !== AUTOMATION_CONTEXT_MODE.fresh) {
    return toChatRunnerMessages(input.sessionId, input.activeMessages)
  }
  const currentTurn = input.activeMessages.filter((message) => message.turn_id === input.turnId)
  if (currentTurn.length === 0) {
    return Effect.die(new Error("Fresh Automation run has no durable current-turn messages"))
  }
  return toChatRunnerMessages(input.sessionId, currentTurn)
}

export const isAgentEvent = (output: AgentEvent | LoopResult): output is AgentEvent =>
  "_tag" in output

export const runnerError = (input: Pick<ChatRun, "sessionId">, message: string): ChatMessageError =>
  new ChatMessageError({
    reason: "runner",
    message,
    sessionId: input.sessionId
  })

export const historyError = (
  input: Pick<ChatRun, "sessionId">,
  error: ResultHistoryError
): ChatMessageError =>
  new ChatMessageError({
    reason: "runner",
    message: error.message,
    sessionId: input.sessionId,
    ...(error.cause === undefined ? {} : { cause: error.cause })
  })

export const appendEventBatches = Effect.fn("ChatMessage.appendEventBatches")(function* (
  host: RunHost,
  input: ChatRun,
  batches: ReadonlyArray<ChatEventBatch>,
  options?: { readonly allowAborted?: boolean }
): Effect.fn.Return<void, unknown, ChatEventStore> {
  if (batches.length === 0) return
  const events = yield* ChatEventStore
  const write = Effect.forEach(
    coalesceEventBatches(batches),
    (batch) =>
      events
        .append({
          sessionId: input.sessionId,
          events: batch.map((event) => ({ event, runId: input.runId }))
        })
        .pipe(
          Effect.tap((committed) =>
            Effect.sync(() => {
              input.eventSequence.value = committed.headSequence
            })
          )
        ),
    { discard: true }
  )
  yield* options?.allowAborted === true
    ? Effect.uninterruptible(write)
    : whileRunActive(host, input, write)
})

export const accumulateRunTotals = (
  previous: RunTotals | undefined,
  result: LoopResult
): RunTotals => ({
  prompt: (previous?.prompt ?? 0) + result.usage.prompt_tokens,
  completion: (previous?.completion ?? 0) + result.usage.completion_tokens,
  cacheRead: (previous?.cacheRead ?? 0) + result.usage.cache_read_tokens,
  cacheWrite: (previous?.cacheWrite ?? 0) + result.usage.cache_write_tokens,
  cost: previous === undefined ? result.usage.cost : addCost(previous.cost, result.usage.cost),
  durationMs: (previous?.durationMs ?? 0) + result.duration_ms,
  toolTimeMs: (previous?.toolTimeMs ?? 0) + result.tool_time_ms,
  steps: (previous?.steps ?? 0) + result.steps
})

export const runTotalsUsage = (totals: RunTotals): StoredRunUsage => ({
  prompt: totals.prompt,
  completion: totals.completion,
  total: totals.prompt + totals.completion + totals.cacheRead + totals.cacheWrite,
  cache_read: totals.cacheRead,
  cache_write: totals.cacheWrite,
  ...(totals.cost === undefined ? {} : { cost: totals.cost })
})

interface PersistedRunFailure {
  readonly code: ChatRunErrorCode
  readonly message: string
}

const CONTEXT_OVERFLOW_MESSAGE =
  "Your input exceeds this model's context window. Shorten the conversation or use a larger-context model."

export const persistedRunFailure = (cause: Cause.Cause<unknown>): PersistedRunFailure => {
  const squashed = Cause.squash(cause)
  const detail = [...errorChain(squashed)]
    .reverse()
    .find((error) => error.message.trim().length > 0)
  const message = failureText(detail?.message ?? "", "The assistant run failed")
  const code = providerErrorCode(squashed) ?? "runner_error"
  return code === CHAT_RUN_ERROR_CODE.contextLengthExceeded
    ? { code, message: CONTEXT_OVERFLOW_MESSAGE }
    : { code, message }
}

const ABORTED_WITHOUT_TERMINAL = "Arden stopped before finishing."

const confirmRunTerminal = Effect.fn("ChatMessage.confirmRunTerminal")(function* (
  input: Pick<ChatRun, "runId">
): Effect.fn.Return<void, never, ChatWriteStore> {
  const store = yield* ChatWriteStore
  const terminal = yield* persistRunTerminal(
    store.fail({
      runId: input.runId,
      code: "run_interrupted",
      message: ABORTED_WITHOUT_TERMINAL
    })
  )
  if (Result.isFailure(terminal)) {
    if (isRunAlreadyTerminal(terminal.failure)) return
    yield* Effect.logWarning("Could not close an aborted Chat run", {
      runId: input.runId,
      failure: terminal.failure
    })
    return
  }
  yield* Effect.logWarning("Closed an aborted Chat run that had no terminal write", {
    runId: input.runId
  })
})

export const finishWithFailure = Effect.fn("ChatMessage.finishWithFailure")(function* (
  host: RunHost,
  input: ChatRun,
  cause: Cause.Cause<unknown>
): Effect.fn.Return<void, never, ChatWriteStore> {
  const store = yield* ChatWriteStore
  yield* host.lifecycle.withPermit(
    Effect.gen(function* () {
      if (input.signal.aborted) {
        if (!input.stop.claimed()) yield* confirmRunTerminal(input)
        return
      }
      yield* Effect.logError("Chat runner failed", cause)
      const failure = persistedRunFailure(cause)
      const terminal = yield* persistRunTerminal(
        store.fail({
          runId: input.runId,
          code: failure.code,
          message: failure.message
        })
      )
      if (Result.isFailure(terminal) && !isRunAlreadyTerminal(terminal.failure))
        yield* Effect.logError("Could not persist failed chat run", terminal.failure)
    })
  )
})
