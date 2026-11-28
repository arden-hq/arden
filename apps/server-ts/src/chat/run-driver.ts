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
  TOKEN_USAGE_SCOPE,
  TOOL_KIND,
  TOOL_PRESENTATION,
  contextSize,
  contextUsage
} from "@arden-hq/protocol/chat"
import { isPublicActivityTool } from "@arden-hq/protocol/views"
import { ROLE } from "@arden-hq/std/message-vocabulary"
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
import { WorkStore } from "../persistence/work/store.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import {
  advanceEventSequence,
  makeDurableTools,
  whileRunActive,
  type ToolRun
} from "./durable-tools.js"
import {
  answerFixInHistory,
  makeLoopEventMapper,
  terminalTextAnchor,
  type ChatEventBatch
} from "./loop-events.js"
import { ChatMessageError, mapWriteError } from "./message-errors.js"
import {
  accumulateRunTotals,
  appendEventBatches,
  finishWithFailure,
  historyError,
  isAgentEvent,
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

interface RunPurposeObserver {
  readonly begin: () => void
  readonly checkpoint: (messages: ReadonlyArray<ChatRunnerMessage>) => void
  readonly steer: (messages: ReadonlyArray<ChatRunnerMessage>) => void
  readonly work: (event: ToolStarted) => void
  readonly stop: () => void
}

const makeRunPurposeObserver = ({
  run,
  turnId,
  messages,
  launch
}: {
  readonly run: ToolRun
  readonly turnId: string
  readonly messages: ReadonlyArray<ChatRunnerMessage>
  readonly launch: (request: RunPurposeLaunchRequest, settled: () => void) => void
}): RunPurposeObserver => {
  let latest = messages
  let revision = 0
  let began = false
  let pending: { readonly batch: ReadonlyArray<ToolCall>; readonly revision: number } | undefined
  let active: AbortController | undefined
  let stopped = false
  const seen = new Set<string>()

  const start = (): void => {
    if (stopped || active !== undefined || pending === undefined) return
    const snapshot = pending
    pending = undefined
    const controller = new AbortController()
    active = controller
    launch(
      {
        run: { ...run, signal: AbortSignal.any([run.signal, controller.signal]) },
        turnId,
        batch: snapshot.batch,
        unchanged: () => !stopped && snapshot.revision === revision
      },
      () => {
        if (active !== controller) return
        active = undefined
        start()
      }
    )
  }

  const stop = (): void => {
    stopped = true
    pending = undefined
    active?.abort()
    run.signal.removeEventListener("abort", stop)
  }
  if (run.signal.aborted) stop()
  else run.signal.addEventListener("abort", stop, { once: true })

  const describeTask = (): void => {
    began = true
    pending = { batch: [], revision }
    start()
  }

  return {
    begin: () => {
      if (!began && !stopped) describeTask()
    },
    checkpoint: (history) => {
      latest = history
    },
    steer: (accepted) => {
      if (stopped) return
      revision += 1
      latest = [...latest, ...accepted]
      active?.abort()
      describeTask()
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
      pending = { batch, revision }
      start()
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
  let observedResult: StoredRunTerminalResult | undefined
  let quotaPause: ModelAdmission | undefined
  let purpose: RunPurposeObserver | undefined
  const work = Effect.gen(function* () {
    const mapper = makeLoopEventMapper(
      input.assistantMessageId,
      input.runId,
      answerFixInHistory(input.storedMessages, new Set(input.mintedMessageIds))
    )
    const projector = makeResultHistoryProjector({
      initialMessages: input.storedMessages,
      assistantMessageId: input.assistantMessageId,
      assistantMessagePersisted: input.mintedMessageIds.includes(input.assistantMessageId),
      terminalMessageId: `${input.runId}:terminal`,
      automationContextMode: input.automationContextMode,
      turnId: input.turnId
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
    purpose = makeRunPurposeObserver({
      run: input,
      turnId: input.turnId,
      messages: runnerMessages,
      launch: (request, settled) => {
        void runPromise(host.scheduleRunPurpose({ ...request, settled })).catch(() => settled())
      }
    })
    let loopResult: LoopResult | undefined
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
          approvalMode: input.approvalMode,
          outputSchema: input.outputSchema,
          automationId: input.automation?.automationId ?? null,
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
                          Effect.sync(() => {
                            if (pending.length === 0) return
                            purpose?.steer(pending)
                          })
                        )
                      )
                )
              )
            ),
          checkpointMessages: (messages, context, completionMessageId, change) => {
            purpose?.checkpoint([...messages])
            const incremental =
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
                              ...(completionMessageId === undefined ? {} : { completionMessageId }),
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
                                            event: tokenUsageEvent(input, context, projected.count),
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
            input.stop.keep(
              Effect.runSync(projector.checkpoint(messages).pipe(Effect.orElseSucceed(() => [])))
            ),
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
              batches.push(...mapper.map(output))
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
            } else {
              loopResult = output
            }
          }
          yield* appendEventBatches(host, input, batches)
        })
      )
    )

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
    const terminalTextId = terminalTextAnchor(messages)
    const totals = accumulateRunTotals(input.totals, result)
    const usage = runTotalsUsage(totals)
    const structuredData =
      result.object === undefined
        ? null
        : yield* Schema.decodeUnknownEffect(Schema.Json)(result.object)
    const terminalResult = {
      text: result.text,
      data: structuredData,
      usage,
      ...(totals.cost === undefined ? {} : { cost: totals.cost }),
      duration_ms: totals.durationMs,
      tool_time_ms: totals.toolTimeMs,
      steps: totals.steps,
      last_input_tokens: result.last_input_tokens
    } satisfies StoredRunTerminalResult
    observedResult = terminalResult
    yield* appendEventBatches(host, input, mapper.finalText(terminalTextId, result.text))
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
          terminalTextEnded: mapper.hasEnded(terminalTextId),
          supersededMessageIds: mapper.superseded({
            stopReason: result.stop_reason,
            terminalTextId,
            text: result.text
          })
        })
      }).pipe(Effect.mapError(mapWriteError))
    )
    purpose?.stop()
    if (terminal._tag === CHAT_WRITE_FINISH.continued) {
      input.eventSequence.value = terminal.eventSequence
      return yield* runChat(host, {
        ...input,
        storedMessages: terminal.activeMessages,
        assistantMessageId: terminal.assistantMessageId,
        mintedMessageIds: [],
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
  }).pipe(
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.failCause(cause)
      if (host.draining()) return Effect.void
      if (quotaPause !== undefined) return Effect.void
      return finishWithFailure(host, input, cause)
    })
  )

  return yield* work.pipe(
    Effect.ensuring(Effect.sync(() => purpose?.stop())),
    Effect.ensuring(
      Effect.suspend(() =>
        input.signal.aborted && observedResult !== undefined && !host.draining()
          ? host.lifecycle
              .withPermit(store.recordLateOutcome({ runId: input.runId, result: observedResult }))
              .pipe(
                Effect.catchCause((cause) =>
                  Effect.logError("Could not retain the cancelled Run's observed result", {
                    runId: input.runId,
                    cause
                  })
                )
              )
          : Effect.void
      )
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
