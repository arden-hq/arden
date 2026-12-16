import {
  AGENT_EVENT_TAG,
  HISTORY_CHANGE_KIND,
  StopReason,
  type AgentEvent,
  type Result as LoopResult,
  type ToolCall,
  type ToolStarted
} from "@arden-hq/loop"
import type { ChatProjectionEvent } from "@arden-hq/protocol"
import {
  RUN_ACTIVITY_TARGET,
  TOKEN_USAGE_SCOPE,
  TOOL_KIND,
  TOOL_PRESENTATION,
  contextSize,
  contextUsage
} from "@arden-hq/protocol/chat"
import { isPublicActivityTool } from "@arden-hq/protocol/views"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { after, type Timer } from "@arden-hq/std/timer"
import { Cause, Effect, Schema, Stream } from "effect"
import {
  CHAT_WRITE_FINISH,
  ChatWriteStore,
  MODEL_ADMISSION,
  type ChatCheckpointAnchor,
  type ModelAdmission
} from "../persistence/chat/store.js"
import { ChatEventStore } from "../persistence/events/store.js"
import type { StoredRunTerminalResult } from "../persistence/runs/stored-result.js"
import { NOTHING_KEPT, type StoppedOutput } from "./run-stop.js"
import {
  completedSilentTurnTool,
  deliveredRunText,
  SEND_MESSAGE_TOOL_NAME
} from "../persistence/transcript/delivered-messages.js"
import type { StoredMessageEnvelope } from "../persistence/transcript/model.js"
import { WorkStore } from "../persistence/work/store.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import {
  advanceEventSequence,
  makeDurableTools,
  whileRunActive,
  type ToolRun
} from "./durable-tools.js"
import {
  type RunPurposeCompletedTool,
  type RunPurposeResult,
  selectRunPurposePriorMessages
} from "./helper-jobs.js"
import type { CompletionHistoryMessage } from "../models/structured-completion.js"
import {
  answerFixInHistory,
  makeLoopEventMapper,
  terminalTextAnchor,
  type ChatEventBatch,
  type LoopEventMapper
} from "./loop-events.js"
import { ChatMessageError, mapWriteError } from "./message-errors.js"
import {
  accumulateRunTotals,
  appendEventBatches,
  finishWithFailure,
  historyError,
  isAgentEvent,
  isCliTurnTrigger,
  isInteractiveTurnTrigger,
  makeResultHistoryProjector,
  pausedRunFailure,
  runTotalsUsage,
  runnerError,
  toChatRunnerMessages,
  toRunModelMessages,
  type ChatRun,
  type RunHost,
  type RunServices
} from "./run-driver-support.js"
import type { ChatRunnerContextReport, ChatRunnerMessage } from "./runner-contract.js"

interface CheckpointRequest {
  readonly messages: ReadonlyArray<ChatRunnerMessage>
  readonly revision?: number
  readonly context: ChatRunnerContextReport | undefined
  readonly completionMessageId: string | undefined
  readonly eventSequence: number | undefined
}

const sameContext = (
  left: ChatRunnerContextReport | undefined,
  right: ChatRunnerContextReport | undefined
): boolean =>
  left === right ||
  (left !== undefined &&
    right !== undefined &&
    left.inputTokens === right.inputTokens &&
    left.usage.prompt === right.usage.prompt &&
    left.usage.completion === right.usage.completion &&
    left.usage.cache_read === right.usage.cache_read &&
    left.usage.cache_write === right.usage.cache_write)

const sameCheckpoint = (left: CheckpointRequest, right: CheckpointRequest): boolean =>
  left.eventSequence === right.eventSequence &&
  left.completionMessageId === right.completionMessageId &&
  sameContext(left.context, right.context) &&
  (left.revision !== undefined && right.revision !== undefined
    ? left.revision === right.revision
    : left.messages.length === right.messages.length &&
      left.messages.every((message, index) => message === right.messages[index]))

const makeCheckpointGate = (): ((
  request: CheckpointRequest,
  write: () => Promise<number | undefined>
) => Promise<void>) => {
  let stored: { readonly request: CheckpointRequest; readonly done: Promise<void> } | undefined
  return (request, write) => {
    if (stored !== undefined && sameCheckpoint(stored.request, request)) return stored.done
    const done = write().then(
      (covered) => {
        if (stored?.request === request)
          stored = { request: { ...request, eventSequence: covered }, done }
      },
      (error: unknown) => {
        if (stored?.request === request) stored = undefined
        throw error
      }
    )
    stored = { request, done }
    return done
  }
}

const tokenUsageEvent = (
  run: { readonly runId: string; readonly sessionId: string },
  context: ChatRunnerContextReport,
  messageCount: number
): ChatProjectionEvent => ({
  type: "token_usage",
  run_id: run.runId,
  session_id: run.sessionId,
  scope: TOKEN_USAGE_SCOPE.run,
  usage: contextUsage(context.usage),
  context: contextSize(context.inputTokens),
  message_count: messageCount
})

type RunPurposeLaunchRequest = Omit<Parameters<RunHost["scheduleRunPurpose"]>[0], "settled">

const RUN_PURPOSE_BEGIN_DELAY_MS = 400
const RUN_PURPOSE_REFRESH_COOLDOWN_MS = 8_000
const RUN_PURPOSE_CALL_TIMEOUT_MS = 10_000
const RUN_PURPOSE_MAX_HISTORY_EXCHANGES = 24
const RUN_PURPOSE_COMPLETED_TOOL_LIMIT = 8

interface RunPurposeToolCompletion {
  readonly tool_id: string
  readonly name: string
  readonly is_error: boolean
  readonly preview?: string
  readonly result?: string
}

const extractAssistantNote = (message: ChatRunnerMessage | undefined): string | undefined => {
  if (message === undefined || message.role !== ROLE.assistant) return undefined
  if (typeof message.content === "string") {
    const trimmed = message.content.trim()
    if (trimmed.length > 0) return trimmed
  } else if (Array.isArray(message.content)) {
    const joined = message.content
      .map((part) => (typeof part.text === "string" ? part.text.trim() : ""))
      .filter((text) => text.length > 0)
      .join(" ")
      .trim()
    if (joined.length > 0) return joined
  }
  const reasoning = message.reasoning_content?.trim() ?? ""
  if (reasoning.length === 0) return undefined
  const paragraphs = reasoning
    .split(/\n\s*\n/u)
    .map((part) => part.trim())
    .filter((part) => part.length > 0)
  return paragraphs[paragraphs.length - 1] ?? reasoning
}

export interface RunPurposeObserver {
  readonly begin: () => void
  readonly checkpoint: (messages: ReadonlyArray<ChatRunnerMessage>) => void
  readonly steer: (messages: ReadonlyArray<ChatRunnerMessage>) => void
  readonly work: (event: ToolStarted) => void
  readonly finishTool: (completed: RunPurposeToolCompletion) => void
  readonly stop: () => void
}

export const makeRunPurposeObserver = ({
  run,
  turnId,
  messages,
  priorMessages = [],
  beginDelayMs = RUN_PURPOSE_BEGIN_DELAY_MS,
  refreshCooldownMs = RUN_PURPOSE_REFRESH_COOLDOWN_MS,
  callTimeoutMs = RUN_PURPOSE_CALL_TIMEOUT_MS,
  now = Date.now,
  onTimeout,
  launch
}: {
  readonly run: ToolRun
  readonly turnId: string
  readonly messages: ReadonlyArray<ChatRunnerMessage>
  readonly priorMessages?: ReadonlyArray<StoredMessageEnvelope>
  readonly beginDelayMs?: number
  readonly refreshCooldownMs?: number
  readonly callTimeoutMs?: number
  readonly now?: () => number
  readonly onTimeout?: () => void
  readonly launch: (
    request: RunPurposeLaunchRequest,
    settled: (result: RunPurposeResult) => void
  ) => void
}): RunPurposeObserver => {
  let latest = messages
  let revision = 0
  let began = false
  let hasLaunchedToolBatch = false
  let lastLaunchedAt = 0
  let pending:
    | {
        readonly batch: ReadonlyArray<ToolCall>
        readonly agentNote?: string
        readonly revision: number
        readonly immediate: boolean
      }
    | undefined
  let active: AbortController | undefined
  let beginTimer: Timer | undefined
  let cooldownTimer: Timer | undefined
  let timeoutTimer: Timer | undefined
  let stopped = false
  const seen = new Set<string>()
  const completedTools = new Set<string>()
  const recordedCompletedTools = new Set<string>()
  const completedTrail: Array<RunPurposeCompletedTool> = []
  let publishedTrailCursor = 0
  let helperHistory: Array<CompletionHistoryMessage> = []
  const seenInputIds = new Set<string>()

  const clearBeginTimer = (): void => {
    if (beginTimer === undefined) return
    beginTimer.cancel()
    beginTimer = undefined
  }

  const clearCooldownTimer = (): void => {
    if (cooldownTimer === undefined) return
    cooldownTimer.cancel()
    cooldownTimer = undefined
  }

  const clearTimeoutTimer = (): void => {
    if (timeoutTimer === undefined) return
    timeoutTimer.cancel()
    timeoutTimer = undefined
  }

  const detachActive = (): void => {
    clearTimeoutTimer()
    const current = active
    active = undefined
    current?.abort()
  }

  const start = (): void => {
    if (stopped || active !== undefined || pending === undefined) return
    const activeBatch =
      pending.batch.length === 0
        ? pending.batch
        : pending.batch.filter((call) => !completedTools.has(call.id))
    if (pending.batch.length > 0 && activeBatch.length === 0) {
      pending = undefined
      clearCooldownTimer()
      return
    }
    if (!pending.immediate && lastLaunchedAt > 0) {
      const remaining = refreshCooldownMs - (now() - lastLaunchedAt)
      if (remaining > 0) {
        if (cooldownTimer === undefined) {
          cooldownTimer = after(remaining, () => {
            cooldownTimer = undefined
            start()
          })
        }
        return
      }
    }
    clearCooldownTimer()
    const snapshot = pending
    pending = undefined
    const controller = new AbortController()
    active = controller
    lastLaunchedAt = now()
    if (callTimeoutMs > 0) {
      timeoutTimer = after(callTimeoutMs, () => {
        timeoutTimer = undefined
        if (active !== controller) return
        active = undefined
        controller.abort()
        onTimeout?.()
        start()
      })
    }
    const resetHistory = helperHistory.length >= RUN_PURPOSE_MAX_HISTORY_EXCHANGES * 2
    if (resetHistory) {
      helperHistory = []
      seenInputIds.clear()
    }
    const historySnapshot = helperHistory.length === 0 ? undefined : [...helperHistory]
    const seenInputsSnapshot = seenInputIds.size === 0 ? undefined : new Set(seenInputIds)
    const trailCursorAtLaunch = completedTrail.length
    const completedTrailSnapshot = completedTrail
      .slice(publishedTrailCursor)
      .slice(-RUN_PURPOSE_COMPLETED_TOOL_LIMIT)
    launch(
      {
        run: { ...run, signal: AbortSignal.any([run.signal, controller.signal]) },
        turnId,
        priorMessages,
        ...(historySnapshot === undefined ? {} : { history: historySnapshot }),
        ...(seenInputsSnapshot === undefined ? {} : { seenInputIds: seenInputsSnapshot }),
        ...(completedTrailSnapshot.length === 0 ? {} : { completedTools: completedTrailSnapshot }),
        ...(snapshot.agentNote === undefined ? {} : { agentNote: snapshot.agentNote }),
        batch: activeBatch,
        unchanged: () =>
          !stopped &&
          snapshot.revision === revision &&
          (activeBatch.length === 0 || activeBatch.some((call) => !completedTools.has(call.id)))
      },
      (result) => {
        if (active !== controller) return
        clearTimeoutTimer()
        active = undefined
        if (result.outcome === "published" && result.exchange !== undefined) {
          helperHistory.push(
            { role: ROLE.user, content: result.exchange.user },
            { role: ROLE.assistant, content: result.exchange.assistant }
          )
          for (const id of result.exchange.inputIds) seenInputIds.add(id)
          publishedTrailCursor = Math.max(publishedTrailCursor, trailCursorAtLaunch)
        } else if (result.outcome === "skipped") {
          lastLaunchedAt = 0
        }
        start()
      }
    )
  }

  const stop = (): void => {
    stopped = true
    pending = undefined
    clearBeginTimer()
    clearCooldownTimer()
    detachActive()
    run.signal.removeEventListener("abort", stop)
  }
  if (run.signal.aborted) stop()
  else run.signal.addEventListener("abort", stop, { once: true })

  const describeTaskNow = (): void => {
    began = true
    pending = { batch: [], revision, immediate: true }
    start()
  }

  return {
    begin: () => {
      if (began || stopped || hasLaunchedToolBatch) return
      began = true
      if (beginDelayMs <= 0) {
        describeTaskNow()
        return
      }
      beginTimer = after(beginDelayMs, () => {
        beginTimer = undefined
        if (stopped || hasLaunchedToolBatch) return
        describeTaskNow()
      })
    },
    checkpoint: (history) => {
      latest = history
    },
    steer: (accepted) => {
      if (stopped) return
      clearBeginTimer()
      clearCooldownTimer()
      revision += 1
      hasLaunchedToolBatch = false
      lastLaunchedAt = 0
      latest = [...latest, ...accepted]
      detachActive()
      describeTaskNow()
    },
    work: (event) => {
      if (stopped || seen.has(event.tool_id)) return
      const assistant = latest.findLast(
        (message) =>
          message.role === ROLE.assistant &&
          message.tool_calls?.some((call) => call.id === event.tool_id)
      )
      const batch = (assistant?.role === ROLE.assistant ? assistant.tool_calls : undefined) ?? [
        {
          id: event.tool_id,
          type: "function",
          function: { name: event.name, arguments: JSON.stringify(event.args) }
        }
      ]
      for (const call of batch) seen.add(call.id)
      const agentNote = extractAssistantNote(assistant)
      clearBeginTimer()
      began = true
      const immediate = !hasLaunchedToolBatch || pending?.immediate === true
      hasLaunchedToolBatch = true
      pending = {
        batch,
        ...(agentNote === undefined ? {} : { agentNote }),
        revision,
        immediate
      }
      start()
    },
    finishTool: (completed) => {
      if (stopped) return
      completedTools.add(completed.tool_id)
      if (seen.has(completed.tool_id) && !recordedCompletedTools.has(completed.tool_id)) {
        recordedCompletedTools.add(completed.tool_id)
        const rawSummary = completed.preview?.trim() || completed.result?.trim() || ""
        completedTrail.push({
          id: completed.tool_id,
          name: completed.name,
          isError: completed.is_error,
          ...(rawSummary.length === 0 ? {} : { summary: rawSummary })
        })
      }
      if (
        pending !== undefined &&
        pending.batch.length > 0 &&
        pending.batch.every((call) => completedTools.has(call.id))
      ) {
        pending = undefined
        clearCooldownTimer()
      }
    },
    stop
  }
}

export const runChat = Effect.fn("ChatMessage.runChat")(function* (
  host: RunHost,
  input: ChatRun
): Effect.fn.Return<void, unknown, RunServices> {
  const store = yield* ChatWriteStore
  const events = yield* ChatEventStore
  const tasks = yield* WorkStore
  const diagnostics = yield* Diagnostics
  const services = yield* Effect.context<never>()
  const runPromise = Effect.runPromiseWith(services)
  const tools = yield* makeDurableTools(host, input)
  let finished: StoppedOutput | undefined
  let quotaPause: ModelAdmission | undefined
  let purpose: RunPurposeObserver | undefined
  let mapper: LoopEventMapper | undefined
  const work = Effect.gen(function* () {
    const explicitMessaging = input.explicitMessaging === true
    const runMapper = makeLoopEventMapper(
      input.assistantMessageId,
      input.runId,
      answerFixInHistory(input.storedMessages, new Set(input.mintedMessageIds)),
      { bufferBubbles: input.interactiveChat === true && !explicitMessaging, explicitMessaging }
    )
    runMapper.noteMessages(input.storedMessages, { seedTurnId: input.turnId })
    mapper = runMapper
    const projector = makeResultHistoryProjector({
      initialMessages: input.storedMessages,
      assistantMessageId: input.assistantMessageId,
      assistantMessagePersisted: input.mintedMessageIds.includes(input.assistantMessageId),
      terminalMessageId: `${input.runId}:terminal`,
      automationContextMode: input.automationContextMode,
      turnId: input.turnId,
      explicitMessaging
    })
    const checkpointGate = makeCheckpointGate()
    let checkpointAnchor: ChatCheckpointAnchor | undefined
    let appendReady = false
    const runnerMessages = yield* toRunModelMessages({
      sessionId: input.sessionId,
      activeMessages: input.storedMessages,
      automationContextMode: input.automationContextMode,
      turnId: input.turnId
    })
    const treeRootSessionId = yield* store
      .sessionTreeRoot(input.sessionId)
      .pipe(Effect.orElseSucceed(() => input.sessionId))
    const priorPurposeMessages = selectRunPurposePriorMessages(
      input.storedMessages,
      input.turnId,
      input.automationContextMode
    )
    purpose = makeRunPurposeObserver({
      run: input,
      turnId: input.turnId,
      messages: runnerMessages,
      priorMessages: priorPurposeMessages,
      onTimeout: () => {
        void runPromise(
          Effect.logWarning("Timed out describing the current task", {
            runId: input.runId,
            sessionId: input.sessionId,
            timeoutMs: RUN_PURPOSE_CALL_TIMEOUT_MS
          })
        ).catch(() => {})
      },
      launch: (request, settled) => {
        void runPromise(host.scheduleRunPurpose({ ...request, settled })).catch(() =>
          settled({ outcome: "failed" })
        )
      }
    })
    let loopResult: LoopResult | undefined
    input.stop.producing()
    const iterable = yield* Effect.try({
      try: () =>
        host.runner({
          reportModelTiming: (timing) => {
            void runPromise(
              diagnostics.operational({
                ...timing,
                code: "chat.model_phase",
                severity: "info",
                runId: input.runId,
                sessionId: input.sessionId
              })
            ).catch(() => {})
          },
          sessionId: input.sessionId,
          treeRootSessionId,
          runId: input.runId,
          turnId: input.turnId,
          assistantMessageId: input.assistantMessageId,
          mintedMessageIds: input.mintedMessageIds,
          model: input.model,
          reasoningEffort: input.reasoningEffort,
          ...(input.serviceTier === undefined ? {} : { serviceTier: input.serviceTier }),
          approvalMode: input.approvalMode,
          outputSchema: input.outputSchema,
          automationId: input.automation?.automationId ?? null,
          interactiveChat: input.interactiveChat === true,
          explicitMessaging,
          messages: runnerMessages,
          executionBudget: () => runPromise(store.executionBudget(input.runId)),
          admitModelRequest: async (sampleId) => {
            if (host.draining()) throw new Error("Draining for a restart")
            const admission = await runPromise(
              store.admitModelRequest(
                input.runId,
                sampleId,
                input.model === null ? undefined : host.planReading(input.model)
              )
            )
            if (admission.kind === MODEL_ADMISSION.paused) {
              quotaPause = admission
              throw new Error(`Paused on a plan limit until ${admission.until}`)
            }
            purpose?.begin()
          },
          recordModelUsage: (sample) =>
            runPromise(
              store
                .recordModelUsage({
                  runId: input.runId,
                  ...sample
                })
                .pipe(Effect.andThen(tasks.stopSpent({ runId: input.runId })))
            ),
          waitForPendingMessages: (signal) => host.waitForPendingMessages(input.runId, signal),
          peekPendingInput: () => runPromise(store.peekPendingInput(input.runId)),
          getPendingMessages: () =>
            runPromise(
              host.lifecycle.withPermit(
                Effect.suspend(() =>
                  input.signal.aborted
                    ? Effect.succeed([])
                    : store.drainPending(input.runId).pipe(
                        Effect.mapError(mapWriteError),
                        Effect.flatMap((pending) => toChatRunnerMessages(input.sessionId, pending)),
                        Effect.tap((pending) =>
                          pending.length === 0
                            ? Effect.void
                            : events
                                .append({
                                  sessionId: input.sessionId,
                                  events: [
                                    {
                                      event: {
                                        type: "run_activity",
                                        run_id: input.runId,
                                        description: "",
                                        target: { kind: RUN_ACTIVITY_TARGET.run }
                                      },
                                      runId: input.runId
                                    }
                                  ]
                                })
                                .pipe(
                                  Effect.tap((committed) =>
                                    Effect.sync(() => {
                                      advanceEventSequence(input, committed)
                                      purpose?.steer(pending)
                                    })
                                  ),
                                  Effect.catchCause(() =>
                                    Effect.sync(() => {
                                      purpose?.steer(pending)
                                    })
                                  )
                                )
                        )
                      )
                )
              )
            ),
          checkpointMessages: (messages, context, completionMessageId, change) => {
            purpose?.checkpoint([...messages])
            const deliversBubble =
              explicitMessaging &&
              change?.kind === HISTORY_CHANGE_KIND.append &&
              change.messages.some(
                (message) => message.role === ROLE.tool && message.delivered_message !== undefined
              )
            const incremental =
              !deliversBubble &&
              change?.kind === HISTORY_CHANGE_KIND.append &&
              appendReady &&
              checkpointAnchor !== undefined
            const snapshot =
              change?.kind === HISTORY_CHANGE_KIND.replace || incremental
                ? change.messages
                : [...messages]
            const anchor = incremental ? checkpointAnchor : undefined
            const done = checkpointGate(
              {
                messages: snapshot,
                ...(change === undefined ? {} : { revision: change.revision }),
                context,
                completionMessageId,
                eventSequence: input.eventSequence.value
              },
              () =>
                runPromise(
                  Effect.suspend(() => {
                    if (input.signal.aborted) return Effect.interrupt
                    if (incremental) return projector.checkpointAppend(change)
                    return projector.checkpoint(snapshot).pipe(
                      Effect.map((projected) => ({
                        messages: projected,
                        count: projected.length
                      }))
                    )
                  }).pipe(
                    Effect.mapError((error) => historyError(input, error)),
                    Effect.flatMap((projected) =>
                      Effect.sync(() => {
                        runMapper.noteMessages(projected.messages)
                      }).pipe(
                        Effect.andThen(
                          whileRunActive(
                            host,
                            input,
                            Effect.suspend(() => {
                              const eventSequence = input.eventSequence.value
                              return store
                                .checkpoint({
                                  runId: input.runId,
                                  messages: projected.messages,
                                  ...(anchor === undefined ? {} : { appendFrom: anchor }),
                                  ...(completionMessageId === undefined
                                    ? {}
                                    : { completionMessageId }),
                                  ...(eventSequence === undefined ? {} : { eventSequence }),
                                  ...(context === undefined
                                    ? {}
                                    : { lastInputTokens: context.inputTokens })
                                })
                                .pipe(
                                  Effect.mapError(mapWriteError),
                                  Effect.flatMap((persistedAnchor) =>
                                    context === undefined
                                      ? Effect.succeed({ covered: eventSequence, persistedAnchor })
                                      : events
                                          .append({
                                            sessionId: input.sessionId,
                                            events: [
                                              {
                                                event: tokenUsageEvent(
                                                  input,
                                                  context,
                                                  projected.count
                                                ),
                                                runId: input.runId
                                              }
                                            ]
                                          })
                                          .pipe(
                                            Effect.map((committed) => {
                                              advanceEventSequence(input, committed)
                                              const covered =
                                                committed.headSequence === (eventSequence ?? 0) + 1
                                                  ? committed.headSequence
                                                  : eventSequence
                                              return { covered, persistedAnchor }
                                            })
                                          )
                                  )
                                )
                            })
                          )
                        )
                      )
                    )
                  )
                ).then(({ covered, persistedAnchor }) => {
                  checkpointAnchor = persistedAnchor
                  appendReady = true
                  return covered
                })
            )
            return done.catch((cause: unknown) => {
              appendReady = false
              throw cause
            })
          },
          keepStopped: (messages) =>
            input.stop.keep({
              messages: Effect.runSync(
                projector.checkpoint(messages).pipe(Effect.orElseSucceed(() => []))
              ),
              result: undefined
            }),
          tools,
          signal: input.signal
        }),
      catch: (cause) =>
        new ChatMessageError({
          reason: "runner",
          message: "Chat runner failed to start",
          sessionId: input.sessionId,
          cause
        })
    })

    yield* Stream.fromAsyncIterable(
      iterable,
      (cause) =>
        new ChatMessageError({
          reason: "runner",
          message: "Chat runner failed while streaming",
          sessionId: input.sessionId,
          cause
        })
    ).pipe(
      Stream.groupedWithin(64, "16 millis"),
      Stream.runForEach(
        Effect.fn("ChatMessage.publishOutputs")(function* (
          outputs: ReadonlyArray<AgentEvent | LoopResult>
        ) {
          const batches: ChatEventBatch[] = []
          for (const output of outputs) {
            if (loopResult !== undefined) {
              return yield* new ChatMessageError({
                reason: "runner",
                message: "Chat runner emitted output after its terminal result",
                sessionId: input.sessionId
              })
            }
            if (typeof output !== "object" || output === null) {
              return yield* runnerError(input, "Chat runner emitted an unstructured value")
            }
            if (isAgentEvent(output)) {
              batches.push(...runMapper.map(output))
              if (
                output._tag === AGENT_EVENT_TAG.toolStarted &&
                !output.parent_id &&
                output.host.presentation !== TOOL_PRESENTATION.conversation &&
                (output.host.kind === TOOL_KIND.agent ||
                  isPublicActivityTool(
                    output.name,
                    output.host.presentation === TOOL_PRESENTATION.status
                      ? TOOL_PRESENTATION.status
                      : undefined
                  ))
              )
                purpose?.work(output)
              else if (output._tag === AGENT_EVENT_TAG.toolCompleted && !output.parent_id)
                purpose?.finishTool(output)
            } else {
              loopResult = output
            }
          }
          yield* appendEventBatches(host, input, batches)
        })
      )
    )

    finished = NOTHING_KEPT
    if (loopResult === undefined) {
      return yield* runnerError(input, "Structured Chat runner ended without a terminal result")
    }
    const result = loopResult
    if (result.stop_reason === StopReason.PAUSED) {
      const reasons = new Set(result.paused_tools.map((tool) => tool.reason))
      const failure = pausedRunFailure(reasons)
      if (failure !== undefined) {
        yield* whileRunActive(
          host,
          input,
          store.fail({ runId: input.runId, ...failure }).pipe(Effect.mapError(mapWriteError))
        )
      }
      return
    }

    const messages = yield* projector.result(result)
    runMapper.noteMessages(messages)
    const priorTurnIds = new Set(
      input.storedMessages
        .filter((message) => message.turn_id !== input.turnId)
        .map((message) => message.message_id)
    )
    const delivered = explicitMessaging
      ? deliveredRunText(messages, { skipMessageIds: priorTurnIds })
      : ""
    const terminalText = explicitMessaging ? delivered : result.text
    const silentToolCompleted = completedSilentTurnTool(messages, { skipMessageIds: priorTurnIds })
    if (
      explicitMessaging &&
      result.stop_reason === StopReason.MAX_OUTPUT_LENGTH &&
      delivered.length === 0
    ) {
      yield* whileRunActive(
        host,
        input,
        store
          .checkpoint({
            runId: input.runId,
            messages,
            ...(input.eventSequence.value === undefined
              ? {}
              : { eventSequence: input.eventSequence.value })
          })
          .pipe(Effect.mapError(mapWriteError))
      )
      return yield* runnerError(
        input,
        result.text.length > 0
          ? result.text
          : "Stopped at the model output limit before delivering a reply."
      )
    }
    if (
      !explicitMessaging &&
      input.interactiveChat === true &&
      result.stop_reason === StopReason.END_TURN &&
      terminalText.trim().length === 0 &&
      result.object === undefined &&
      !silentToolCompleted
    ) {
      yield* whileRunActive(
        host,
        input,
        store
          .checkpoint({
            runId: input.runId,
            messages,
            ...(input.eventSequence.value === undefined
              ? {}
              : { eventSequence: input.eventSequence.value })
          })
          .pipe(Effect.mapError(mapWriteError))
      )
      return yield* runnerError(input, "The model finished without returning a reply.")
    }
    if (
      explicitMessaging &&
      result.stop_reason === StopReason.END_TURN &&
      delivered.length === 0 &&
      !silentToolCompleted
    ) {
      yield* Effect.logWarning(
        `Explicit-messaging run ended without ${SEND_MESSAGE_TOOL_NAME} or no_reply`,
        {
          runId: input.runId,
          sessionId: input.sessionId,
          steps: result.steps
        }
      )
    }
    const terminalTextId = terminalTextAnchor(messages)
    const totals = accumulateRunTotals(input.totals, result)
    const usage = runTotalsUsage(totals)
    const structuredData =
      result.object === undefined
        ? null
        : yield* Schema.decodeUnknownEffect(Schema.Json)(result.object)
    const terminalResult = {
      text: terminalText,
      data: structuredData,
      usage,
      ...(totals.cost === undefined ? {} : { cost: totals.cost }),
      duration_ms: totals.durationMs,
      tool_time_ms: totals.toolTimeMs,
      steps: totals.steps,
      last_input_tokens: result.last_input_tokens
    } satisfies StoredRunTerminalResult
    finished = { messages, result: terminalResult }
    yield* appendEventBatches(
      host,
      input,
      explicitMessaging
        ? runMapper.reconcileDelivered(messages, priorTurnIds)
        : runMapper.finalText(terminalTextId, terminalText)
    )
    const terminal = yield* whileRunActive(
      host,
      input,
      Effect.gen(function* () {
        yield* store.checkpoint({
          runId: input.runId,
          messages,
          ...(input.eventSequence.value === undefined
            ? {}
            : { eventSequence: input.eventSequence.value })
        })
        return yield* store.finish({
          runId: input.runId,
          messages,
          result: terminalResult,
          stopReason: result.stop_reason,
          usage,
          lastInputTokens: result.last_input_tokens,
          terminalTextEnded: runMapper.hasEnded(terminalTextId),
          supersededMessageIds: runMapper.superseded({
            stopReason: result.stop_reason,
            terminalTextId,
            text: terminalText
          })
        })
      }).pipe(Effect.mapError(mapWriteError))
    )
    finished = undefined
    purpose?.stop()
    if (terminal._tag === CHAT_WRITE_FINISH.continued) {
      input.eventSequence.value = terminal.eventSequence
      return yield* runChat(host, {
        ...input,
        storedMessages: terminal.activeMessages,
        assistantMessageId: terminal.assistantMessageId,
        mintedMessageIds: [],
        interactiveChat:
          input.interactiveSession === true && isInteractiveTurnTrigger(terminal.activeMessages),
        explicitMessagingAllowed: input.explicitMessagingAllowed === true,
        explicitMessaging:
          input.explicitMessagingAllowed === true && !isCliTurnTrigger(terminal.activeMessages),
        totals
      })
    }
    if (input.automation === null) {
      yield* host.continueTask({
        sessionId: input.sessionId,
        afterRunId: input.runId,
        approvalMode: input.approvalMode
      })
    }
    if (input.interactiveChat === true && result.stop_reason === StopReason.END_TURN) {
      host.onInteractiveReplyComplete?.(input.sessionId)
    }
  }).pipe(
    Effect.catchCause(
      Effect.fn("ChatMessage.handleRunFailure")(function* (cause) {
        yield* appendEventBatches(host, input, mapper?.flushPending() ?? [], {
          allowAborted: true
        }).pipe(Effect.catchCause(() => Effect.void))
        if (Cause.hasInterruptsOnly(cause)) return yield* Effect.failCause(cause)
        if (host.draining()) return
        if (quotaPause !== undefined) return
        return yield* finishWithFailure(host, input, cause)
      })
    )
  )

  return yield* work.pipe(
    Effect.ensuring(Effect.sync(() => purpose?.stop())),
    Effect.ensuring(
      Effect.sync(() => {
        if (input.stop.claimed() && finished !== undefined) input.stop.keep(finished)
      })
    ),
    Effect.ensuring(
      tasks.stopSpent({ runId: input.runId }).pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Could not check the Run's Task budget", {
            runId: input.runId,
            cause
          })
        )
      )
    )
  )
})
