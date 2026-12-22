import { AGENT_MODE, CHAT_RUN_ERROR_CODE } from "@arden-hq/protocol/chat"
import { isTerminalRunStatus } from "@arden-hq/protocol/runs"
import {
  failedToolResult,
  PauseRequested,
  ToolExecutionError,
  type HeldToolCall,
  type ToolResult
} from "@arden-hq/loop"
import { errorMessage } from "@arden-hq/std/errors"
import { Cause, Effect, Option, Result, Semaphore } from "effect"
import { RecordedToolPause } from "../execution/recorded-tool-pause.js"
import type { SessionRequestBudget } from "../models/provider.js"
import type { ChatSendReceipt } from "../persistence/chat/send-contracts.js"
import {
  CHAT_AGENT_SPAWN_REASON,
  ChatAgentSpawnError,
  ChatWriteConflictError,
  ChatWriteError,
  ChatWriteStore,
  type ChatWriteResume,
  type ChatWriteSpawnAgentInput
} from "../persistence/chat/store.js"
import type { CommittedEventBatch, EventDraft } from "../persistence/events/model.js"
import { ChatEventStore } from "../persistence/events/store.js"
import { nextId } from "../persistence/sqlite/deps.js"
import { RUN_AUTHORITY_STATE } from "../persistence/sqlite/run-context.js"
import { TOOL_STATUS } from "../persistence/sqlite/status-sets.js"
import { CALL_PLAN } from "../persistence/sqlite/task-next-move.js"
import { cleanApprovalDraft } from "../persistence/tools/approval-draft.js"
import {
  MUTATION_BLOCKER,
  TOOL_EXECUTION_BEGIN,
  TOOL_MUTATION_STALLED,
  TOOL_OUTCOME_UNCERTAIN,
  TOOL_PERSISTENCE_FAILED,
  TOOL_STORE_FAILURE,
  ToolExecutionStore,
  ToolExecutionStoreError,
  type ToolExecutionIdentity
} from "../persistence/tools/store.js"
import { TASK_TOOL_CALL_PLAN, taskDirectionReview } from "../persistence/work/task-direction.js"
import { toolFailure, toolRefusal } from "../tools/tool-failure.js"
import type { ChatMessageFailure } from "./message-errors.js"
import type {
  ChatRunnerSendMessageRequest,
  ChatRunnerSpawnAgentRequest,
  ChatRunnerToolRequest,
  ChatRunnerTools,
  ServerToolRun
} from "./runner-contract.js"
import { toolOutputEvent, toolProgressEvent, toolWaitingEvent } from "./loop-events.js"

export interface ToolHost {
  readonly lifecycle: Semaphore.Semaphore
  readonly reserveAgent?: SessionRequestBudget["reserveAgent"]
  readonly launch: (
    run: ChatWriteResume,
    controller: AbortController,
    onDeclined?: () => void
  ) => Effect.Effect<void>
  readonly cancelAgent: (input: {
    readonly runId: string
  }) => Effect.Effect<void, ChatMessageFailure>
  readonly sendMessage: (
    request: ChatRunnerSendMessageRequest
  ) => Effect.Effect<ChatSendReceipt, ChatMessageFailure>
  readonly detachedRun: (input: {
    readonly sessionId: string
    readonly runId: string
  }) => Effect.Effect<ServerToolRun, ChatMessageFailure>
  readonly draining: () => boolean
  readonly heldBackground: HeldBackground
}

export interface ToolRun {
  readonly sessionId: string
  readonly runId: string
  readonly signal: AbortSignal
  readonly eventSequence: { value: number | undefined }
}

type ToolOperation = Parameters<ChatRunnerTools["execute"]>[1]

interface MutationHalt {
  readonly reason: string
  readonly detail?: string | undefined
  readonly recordedToolCallId?: string
}

interface MutationLane {
  halt: MutationHalt | undefined
  readonly permit: Semaphore.Semaphore
  readonly backgrounded: Set<string>
}

interface Halt extends MutationHalt {
  readonly cause?: Cause.Cause<unknown>
}

const UNCERTAIN_MUTATION =
  "A state-changing tool outcome is uncertain and must be verified before another mutation"
const STALLED_MUTATION = "An earlier change in this run was approved but never ran"
const SETTLING = toolRefusal(
  "This run's Task is finished, so this did not run. Say your closing reply.",
  "Not run: the Task is finished"
)
const REVOKED = toolRefusal(
  "This run may no longer act for its work, so this did not run.",
  "Not run: the run was stopped"
)

const UNRECORDED_APPROVAL_RESULT = Object.freeze({
  content: "Tool approval could not be recorded, so the tool was not executed.",
  preview: "Tool approval was not recorded",
  is_error: true,
  retryable: false,
  data: Object.freeze({ outcome: "approval_not_recorded" })
} satisfies ToolResult)

const makeLane = (): MutationLane => ({
  halt: undefined,
  permit: Semaphore.makeUnsafe(1),
  backgrounded: new Set<string>()
})

const makeMutationLanes = () => {
  const foreground = makeLane()
  const detachedDefault = makeLane()
  const detachedByOrigin = new Map<string, MutationLane>()

  const forRequest = (request: ChatRunnerToolRequest, detached: boolean): MutationLane => {
    if (!detached) return foreground
    if (request.plan?.kind !== TASK_TOOL_CALL_PLAN.call) return detachedDefault
    let lane = detachedByOrigin.get(request.plan.toolCallId)
    if (lane === undefined) {
      lane = makeLane()
      detachedByOrigin.set(request.plan.toolCallId, lane)
    }
    return lane
  }

  const serialize = <A, E>(
    lane: MutationLane,
    toolCallId: string,
    effect: Effect.Effect<A, E>,
    backgrounded: Promise<void> | undefined
  ): Effect.Effect<A, E> =>
    Effect.uninterruptibleMask((restore) =>
      restore(lane.permit.take(1)).pipe(
        Effect.andThen(() => {
          let held = true
          const release = (): void => {
            if (!held) return
            held = false
            Effect.runSync(lane.permit.release(1))
          }
          void backgrounded?.then(
            () => {
              if (!held) return
              lane.backgrounded.add(toolCallId)
              release()
            },
            () => undefined
          )
          return restore(effect).pipe(
            Effect.ensuring(
              Effect.sync(() => {
                lane.backgrounded.delete(toolCallId)
                release()
              })
            )
          )
        })
      )
    )

  return { forRequest, serialize }
}

const toolIdentity = (
  run: { readonly runId: string; readonly sessionId: string },
  request: ChatRunnerToolRequest
): ToolExecutionIdentity => ({
  runId: run.runId,
  sessionId: run.sessionId,
  toolCallId: request.toolCallId,
  toolName: request.name,
  arguments: request.args,
  changesState: request.changesState,
  ...(request.effect === undefined ? {} : { effect: request.effect }),
  ...(request.source === undefined ? {} : { source: request.source })
})

const spawnInput = (
  run: { readonly runId: string; readonly sessionId: string },
  request: ChatRunnerSpawnAgentRequest
): ChatWriteSpawnAgentInput => {
  const base = {
    parent: {
      runId: run.runId,
      sessionId: run.sessionId,
      toolCallId: request.toolCallId,
      toolName: "spawn_agent",
      arguments: request.arguments,
      changesState: true,
      effect: "arden_db"
    } satisfies ToolExecutionIdentity,
    task: request.task,
    ...(request.outputSchema === undefined ? {} : { outputSchema: request.outputSchema }),
    ...(request.taskItemId === undefined ? {} : { taskItemId: request.taskItemId }),
    ...(request.model === undefined ? {} : { model: request.model }),
    ...(request.reasoningEffort === undefined ? {} : { reasoningEffort: request.reasoningEffort }),
    ...(request.defaultReasoningEffort === undefined
      ? {}
      : { defaultReasoningEffort: request.defaultReasoningEffort }),
    ...(request.name === undefined ? {} : { name: request.name }),
    ...(request.forkHistory === undefined ? {} : { forkHistory: request.forkHistory })
  }
  return request.mode === AGENT_MODE.code
    ? {
        ...base,
        mode: "code",
        workspace: request.workspace,
        ...(request.requestedWorkingDirectory === undefined
          ? {}
          : { requestedWorkingDirectory: request.requestedWorkingDirectory })
      }
    : { ...base, mode: request.mode }
}

const spawnErrorPreview = (reason: ChatAgentSpawnError["reason"]): string => {
  switch (reason) {
    case CHAT_AGENT_SPAWN_REASON.launchBudget:
      return "Agent launch limit reached"
    case CHAT_AGENT_SPAWN_REASON.maxDepth:
      return "Agent depth limit reached"
    case CHAT_AGENT_SPAWN_REASON.invalidParent:
      return "Agent was not started"
    case CHAT_AGENT_SPAWN_REASON.workingDirectory:
      return "Working directory required"
  }
}

const spawnFailure = (cause: unknown): ToolExecutionError => {
  if (cause instanceof ToolExecutionError) return cause
  if (cause instanceof ChatAgentSpawnError) {
    return new ToolExecutionError(cause.message, {
      preview: spawnErrorPreview(cause.reason),
      retryable: cause.retryable
    })
  }
  if (cause instanceof ChatWriteError) return toolFailure(cause, "Agent was not started")
  if (cause instanceof ChatWriteConflictError)
    return toolRefusal(cause.message, "Agent was not started")
  return new ToolExecutionError("The agent Session could not be started", {
    preview: "Agent was not started",
    retryable: true
  })
}

export const makeDurableTools = Effect.fn("ChatMessage.durableTools")(function* (
  host: ToolHost,
  run: ToolRun
): Effect.fn.Return<ChatRunnerTools, never, ChatWriteStore | ChatEventStore | ToolExecutionStore> {
  const store = yield* ChatWriteStore
  const events = yield* ChatEventStore
  const toolStore = yield* ToolExecutionStore
  const context = yield* Effect.context<never>()
  const runPromise = Effect.runPromiseWith(context)
  const lanes = makeMutationLanes()

  const appendToolEvent = (event: EventDraft) =>
    events
      .append({ sessionId: run.sessionId, events: [event] })
      .pipe(Effect.map((committed) => advanceEventSequence(run, committed)))

  const halt = Effect.fn("ChatMessage.haltTool")(function* (
    request: ChatRunnerToolRequest,
    stop: Halt,
    lane: MutationLane
  ): Effect.fn.Return<never, PauseRequested> {
    const cause = stop.cause === undefined ? undefined : Cause.squash(stop.cause)
    if (cause !== undefined) {
      yield* Effect.logWarning("Tool execution halted", {
        tool: request.name,
        reason: stop.reason,
        detail: stop.detail,
        cause: errorMessage(cause)
      })
    }
    const stopped = {
      reason: stop.reason,
      ...(stop.detail === undefined ? {} : { detail: stop.detail }),
      ...(stop.recordedToolCallId === undefined
        ? {}
        : { recordedToolCallId: stop.recordedToolCallId })
    }
    const halted = request.changesState ? (lane.halt ??= stopped) : stopped
    const pause = new PauseRequested(halted.reason, halted.detail)
    return yield* Effect.fail(
      halted.recordedToolCallId === undefined
        ? pause
        : new RecordedToolPause(halted.recordedToolCallId, pause)
    )
  })

  const recordPause = (
    request: ChatRunnerToolRequest,
    identity: ToolExecutionIdentity,
    pause: PauseRequested,
    lane: MutationLane
  ): Effect.Effect<ToolResult, PauseRequested> => {
    const presentation = cleanApprovalDraft(pause.presentation)
    const record: Effect.Effect<void, unknown> =
      pause.presentation !== undefined && presentation === undefined
        ? Effect.fail("Invalid tool approval presentation")
        : toolStore.pause(identity, {
            reason: pause.reason,
            ...(pause.detail === undefined ? {} : { detail: pause.detail }),
            ...(pause.preview === undefined ? {} : { preview: pause.preview }),
            ...(pause.diff === undefined ? {} : { diff: pause.diff }),
            ...(presentation === undefined ? {} : { presentation }),
            ...(pause.data === undefined ? {} : { data: pause.data })
          })
    return record.pipe(
      Effect.matchCauseEffect({
        onFailure: () =>
          toolStore.complete(identity, UNRECORDED_APPROVAL_RESULT).pipe(
            Effect.catchCause((cause) =>
              halt(
                request,
                {
                  reason: TOOL_PERSISTENCE_FAILED,
                  detail: "Tool execution paused before its durable state could be recorded",
                  cause
                },
                lane
              )
            )
          ),
        onSuccess: () =>
          halt(
            request,
            {
              reason: pause.reason,
              detail: pause.detail,
              recordedToolCallId: request.toolCallId
            },
            lane
          )
      })
    )
  }

  const execute = Effect.fn("ChatMessage.executeTool")(function* (
    request: ChatRunnerToolRequest,
    operation: ToolOperation,
    options: { readonly detached: boolean; readonly lane: MutationLane }
  ): Effect.fn.Return<ToolResult, unknown> {
    const { lane } = options
    const identity = toolIdentity(run, request)
    const fenced = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      options.detached ? effect : whileRunActive(host, run, effect)
    if (request.changesState && lane.halt !== undefined) {
      const held = lane.halt
      yield* appendToolEvent({
        event: toolWaitingEvent(request.toolCallId),
        runId: run.runId
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not mark a queued tool call as waiting", {
            tool: request.name,
            cause: errorMessage(Cause.squash(cause))
          })
        )
      )
      const pause = new PauseRequested(held.reason, held.detail)
      return yield* Effect.fail(
        held.recordedToolCallId === undefined
          ? pause
          : new RecordedToolPause(held.recordedToolCallId, pause)
      )
    }
    const begun = yield* fenced(
      toolStore.begin(identity, {
        backgrounded: new Set([...lane.backgrounded, ...host.heldBackground.held(run.runId)]),
        ...(request.plan === undefined ? {} : { plan: request.plan })
      })
    ).pipe(
      Effect.catchCause((cause) => {
        const error = Cause.squash(cause)
        if (
          error instanceof ToolExecutionStoreError &&
          error.reason === TOOL_STORE_FAILURE.blocked
        ) {
          return toolStore
            .requireOutcomeDecision({ runId: run.runId, sessionId: run.sessionId })
            .pipe(
              Effect.catchCause((decisionCause) =>
                halt(
                  request,
                  {
                    reason: TOOL_PERSISTENCE_FAILED,
                    detail: "The uncertain tool outcome could not be saved for a decision",
                    cause: decisionCause
                  },
                  lane
                )
              ),
              Effect.flatMap((blocker) =>
                blocker === MUTATION_BLOCKER.stalled
                  ? halt(request, { reason: TOOL_MUTATION_STALLED, detail: STALLED_MUTATION }, lane)
                  : halt(
                      request,
                      { reason: TOOL_OUTCOME_UNCERTAIN, detail: UNCERTAIN_MUTATION },
                      lane
                    )
              )
            )
        }
        return halt(
          request,
          {
            reason: TOOL_PERSISTENCE_FAILED,
            detail: "Tool execution did not start because its durable state could not be recorded",
            cause
          },
          lane
        )
      })
    )
    if (begun._tag === TOOL_EXECUTION_BEGIN.notAdmitted) {
      if (begun.authority === RUN_AUTHORITY_STATE.settling) return failedToolResult(SETTLING)
      if (!options.detached)
        yield* host.cancelAgent({ runId: run.runId }).pipe(
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Effect.interrupt
              : halt(
                  request,
                  {
                    reason: TOOL_PERSISTENCE_FAILED,
                    detail: "The run lost its authority, but its stop could not be recorded",
                    cause
                  },
                  lane
                )
          )
        )
      return failedToolResult(REVOKED)
    }
    if (begun._tag === TOOL_EXECUTION_BEGIN.recovered) {
      if (request.changesState && begun.outcome.status === TOOL_STATUS.uncertain) {
        return yield* halt(
          request,
          { reason: TOOL_OUTCOME_UNCERTAIN, detail: UNCERTAIN_MUTATION },
          lane
        )
      }
      return begun.outcome.result
    }

    const uncertain = toolStore.uncertain(identity).pipe(
      Effect.catchCause((cause) =>
        halt(
          request,
          {
            reason: TOOL_PERSISTENCE_FAILED,
            detail: "Tool execution stopped because its outcome could not be recorded",
            cause
          },
          lane
        )
      ),
      Effect.flatMap((result) =>
        request.changesState
          ? halt(request, { reason: TOOL_OUTCOME_UNCERTAIN, detail: result.content }, lane)
          : Effect.succeed(result)
      )
    )
    const complete = (result: ToolResult) =>
      toolStore.complete(identity, result).pipe(Effect.catchCause(() => uncertain))

    const admit = (): Promise<ToolResult | undefined> =>
      request.changesState
        ? runPromise(
            toolStore.admitPlanned(identity).pipe(
              Effect.map((plan) =>
                plan === CALL_PLAN.current ? undefined : failedToolResult(taskDirectionReview())
              ),
              Effect.catchCause((cause) =>
                Cause.hasInterruptsOnly(cause)
                  ? Effect.interrupt
                  : halt(
                      request,
                      {
                        reason: TOOL_PERSISTENCE_FAILED,
                        detail: "The call's plan could not be checked against its Task",
                        cause
                      },
                      lane
                    )
              )
            )
          )
        : Promise.resolve(undefined)
    const settled = yield* Effect.result(
      Effect.tryPromise({
        try: () =>
          Promise.resolve(
            operation({
              ...(begun.approval === undefined ? {} : { approval: begun.approval }),
              admit
            })
          ),
        catch: (cause) => cause
      })
    )
    if (Result.isSuccess(settled)) return yield* complete(settled.success)
    const cause = settled.failure
    if (cause instanceof RecordedToolPause) {
      yield* toolStore.suspend(identity, cause.toolCallId).pipe(
        Effect.catchCause((failure) =>
          halt(
            request,
            {
              reason: TOOL_PERSISTENCE_FAILED,
              detail: "The suspended coordinator could not be recorded",
              cause: failure
            },
            lane
          )
        )
      )
      return yield* Effect.fail(cause)
    }
    if (cause instanceof PauseRequested) {
      return yield* cause.reason === TOOL_OUTCOME_UNCERTAIN
        ? uncertain
        : recordPause(request, identity, cause, lane)
    }
    if (cause instanceof ToolExecutionError) {
      return yield* complete(failedToolResult(cause))
    }
    if (host.draining()) return yield* Effect.fail(cause)
    return yield* uncertain
  })

  const runTool = (
    request: ChatRunnerToolRequest,
    operation: ToolOperation,
    options: { readonly detached: boolean; readonly backgrounded?: Promise<void> }
  ): Promise<ToolResult> => {
    const lane = lanes.forRequest(request, options.detached)
    const executed = execute(request, operation, { detached: options.detached, lane })
    return runPromise(
      request.changesState
        ? lanes.serialize(lane, request.toolCallId, executed, options.backgrounded)
        : executed
    )
  }

  const spawnAgent = Effect.fn("ChatMessage.spawnAgent")(
    function* (request: ChatRunnerSpawnAgentRequest) {
      const stage = request.stageContext
      const reservation = stage === undefined ? undefined : { childSessionId: yield* nextId }
      const commit = yield* store.prepareSpawnAgent(spawnInput(run, request), reservation)
      return yield* Effect.uninterruptible(
        host.lifecycle.withPermit(
          Effect.gen(function* () {
            const controller = new AbortController()
            if (host.reserveAgent?.(controller.signal) === false)
              return yield* Effect.fail(
                toolRefusal(
                  "The remaining model requests are reserved for existing agents and final delivery. Use the evidence already available and report any unfinished work.",
                  "No requests for another agent"
                )
              )
            const abort = Effect.sync(() => controller.abort())
            const staged =
              stage === undefined || reservation === undefined
                ? undefined
                : yield* Effect.tryPromise({
                    try: () => stage(reservation.childSessionId),
                    catch: (cause) =>
                      toolRefusal(errorMessage(cause), "Could not share outputs with the agent")
                  }).pipe(Effect.onError(() => abort))
            const cleanup = staged === undefined ? Effect.void : Effect.promise(staged.discard)
            const spawned = yield* commit.pipe(
              Effect.onError(() => abort.pipe(Effect.ensuring(cleanup)))
            )
            const fresh = reservation?.childSessionId === spawned.child.sessionId
            if (!fresh) yield* cleanup
            const onDeclined = fresh
              ? () => {
                  throw new Error("Agent launch was declined")
                }
              : undefined
            yield* Effect.suspend(() => {
              if (fresh && staged?.signal?.aborted === true)
                return Effect.die(new Error("The workflow stopped before launch"))
              return host.launch(spawned.child, controller, onDeclined)
            }).pipe(
              Effect.catchCause(
                Effect.fn("ChatMessage.spawnAgent.launchFailed")(function* (cause) {
                  yield* abort
                  yield* Effect.logError("Could not launch spawned agent Session", {
                    childSessionId: spawned.child.sessionId,
                    childRunId: spawned.child.runId,
                    cause
                  })
                  if (fresh) {
                    yield* cleanup.pipe(
                      Effect.ensuring(
                        store
                          .fail({
                            runId: spawned.child.runId,
                            code: CHAT_RUN_ERROR_CODE.runnerError,
                            message: "The agent could not start"
                          })
                          .pipe(Effect.orDie)
                      )
                    )
                  }
                })
              )
            )
            return spawned.result
          })
        )
      )
    },
    Effect.catchCause((cause) => Effect.fail(spawnFailure(Cause.squash(cause))))
  )

  return {
    execute: (request, operation, options) =>
      runTool(request, operation, {
        detached: false,
        ...(options?.backgrounded === undefined ? {} : { backgrounded: options.backgrounded })
      }),
    executeDetached: (request, operation) => runTool(request, operation, { detached: true }),
    recover: (calls) =>
      runPromise(
        whileRunActive(
          host,
          run,
          toolStore.recover(calls.map((call) => toolIdentity(run, call)))
        ).pipe(
          Effect.map(
            (recovered) =>
              new Map([...recovered].map(([toolCallId, outcome]) => [toolCallId, outcome.result]))
          )
        )
      ),
    holdBackground: (calls) => host.heldBackground.hold(run.runId, calls),
    claimBackground: (toolCallIds) => host.heldBackground.claim(run.runId, toolCallIds),
    spawnAgent: (request) => runPromise(spawnAgent(request)),
    cancelAgent: (request) => runPromise(host.cancelAgent(request)),
    sendMessage: (request) => runPromise(host.sendMessage(request)),
    detachedRun: (input) => runPromise(host.detachedRun(input)),
    emitToolProgress: (request) =>
      runPromise(
        appendToolEvent({
          event: toolProgressEvent(request),
          runId: run.runId,
          admission: "detached"
        })
      ),
    emitToolOutput: (request) =>
      runPromise(
        appendToolEvent({
          event: toolOutputEvent(request),
          runId: run.runId
        })
      ),
    declareEffectTarget: (request) =>
      runPromise(
        toolStore.target({
          runId: run.runId,
          toolCallId: request.toolCallId,
          target: request.target,
          origin: request.origin
        })
      )
  } satisfies ChatRunnerTools
})

export const whileRunActive = <A, E, R>(
  host: Pick<ToolHost, "lifecycle">,
  run: Pick<ToolRun, "signal">,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E, R> =>
  host.lifecycle.withPermit(Effect.suspend(() => (run.signal.aborted ? Effect.interrupt : effect)))

export const advanceEventSequence = (
  run: Pick<ToolRun, "eventSequence">,
  committed: CommittedEventBatch
): void => {
  run.eventSequence.value = Math.max(run.eventSequence.value ?? 0, committed.headSequence)
}

export interface HeldBackground {
  readonly hold: (runId: string, calls: ReadonlyArray<HeldToolCall>) => void
  readonly claim: (
    runId: string,
    toolCallIds: ReadonlyArray<string>
  ) => ReadonlyMap<string, HeldToolCall>
  readonly held: (runId: string) => ReadonlySet<string>
  readonly stop: (runIds?: ReadonlyArray<string>) => void
}

export const makeHeldBackground = (): HeldBackground => {
  const runs = new Map<string, Map<string, HeldToolCall>>()
  return {
    hold: (runId, calls) => {
      const held = runs.get(runId) ?? new Map<string, HeldToolCall>()
      runs.set(runId, held)
      for (const call of calls) {
        held.set(call.toolCallId, call)
        void call.result.finally(() => {
          if (held.get(call.toolCallId) === call) held.delete(call.toolCallId)
          if (held.size === 0 && runs.get(runId) === held) runs.delete(runId)
        })
      }
    },
    claim: (runId, toolCallIds) => {
      const held = runs.get(runId)
      return new Map(
        toolCallIds.flatMap((id) => {
          const call = held?.get(id)
          return call === undefined ? [] : [[id, call] as const]
        })
      )
    },
    held: (runId) => new Set(runs.get(runId)?.keys()),
    stop: (runIds) => {
      for (const runId of runIds ?? [...runs.keys()])
        for (const call of runs.get(runId)?.values() ?? []) call.stop()
    }
  }
}

export const stopHeldOfEndedRuns = Effect.fn("HeldBackground.stopHeldOfEndedRuns")(function* (
  heldBackground: HeldBackground,
  runs: {
    readonly get: (runId: string) => Effect.Effect<{ readonly status: string } | null, unknown>
  },
  runIds: ReadonlyArray<string>
) {
  for (const runId of runIds) {
    if (heldBackground.held(runId).size === 0) continue
    const run = yield* runs.get(runId).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("Could not check whether a run with held calls ended", { runId, cause })
      ),
      Effect.option
    )
    if (Option.isNone(run)) continue
    if (run.value === null || isTerminalRunStatus(run.value.status)) heldBackground.stop([runId])
  }
})
