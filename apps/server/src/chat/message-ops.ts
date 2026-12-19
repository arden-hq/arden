import type { ModelProvider } from "@arden-hq/loop"
import type { ChatAcknowledgementReceipt } from "./message-shape.js"
import { RUN_EXECUTION } from "@arden-hq/protocol/daemon"
import { randomUUID } from "node:crypto"
import { after } from "@arden-hq/std/timer"
import {
  Cause,
  Context,
  Effect,
  Exit,
  Fiber,
  FiberMap,
  Option,
  Scope,
  Semaphore,
  Stream
} from "effect"
import {
  managedOutputHandle,
  type ManagedOutputWriter
} from "../artifacts/managed-output/managed-output.js"
import { runApprovalMode, runPolicyOf } from "../execution/policy.js"
import { timerSleep } from "../lib/timer-sleep.js"
import type { ModelProviderService, ModelRoute } from "../models/provider.js"
import type {
  ChatSendReceipt,
  RunCancelTarget,
  ToolDecisionFields
} from "../persistence/chat/send-contracts.js"
import {
  CHAT_RUN_SCHEDULING,
  CHAT_WRITE_FAILURE,
  ChatWriteError,
  ChatWriteStore,
  type ChatRunScheduling,
  type ChatWriteCancelResult,
  type ChatWriteReceiveResult,
  type ChatWriteResume
} from "../persistence/chat/store.js"
import { STORE_REASON } from "../persistence/errors.js"
import { RunQueries } from "../persistence/runs/queries.js"
import {
  ToolExecutionStore,
  type ApprovalAlternativeInput,
  type ApprovalEditsInput
} from "../persistence/tools/store.js"
import { WorkStore } from "../persistence/work/store.js"
import { currentIso } from "../runtime/clock.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import { TerminalSessions } from "../terminals/service.js"
import {
  makeDurableTools,
  stopHeldOfEndedRuns,
  type HeldBackground,
  type ToolHost
} from "./durable-tools.js"
import {
  CHAT_MESSAGE_FAILURE,
  ChatMessageError,
  mapToolStoreError,
  mapWriteError,
  type ChatMessageFailure
} from "./message-errors.js"
import {
  automationRequestHash,
  makeAutomationMessage,
  makeInputMessage,
  requestHash,
  validateInput,
  type ChatAutomationStartInput,
  type ChatSendInput
} from "./message-input.js"
import { boundAuthority } from "./run-authority.js"
import type { RunServices, TaskContinuationInput } from "./run-driver-support.js"
import type { ChatRunner, ServerToolRun } from "./runner-contract.js"
import { NOTHING_KEPT, type ActiveRun, type StoppedOutput } from "./run-stop.js"

export type ChatRunnerOptions =
  | { readonly runner: ChatRunner | undefined }
  | { readonly runnerFor: (route: ModelRoute) => ChatRunner }

export interface ChatRunnerSource {
  readonly current: () => ChatRunner | undefined
  readonly availability: Stream.Stream<boolean>
}

export const chatRunnerSource = (
  options: ChatRunnerOptions,
  models: ModelProviderService["Service"]
): ChatRunnerSource => {
  if ("runner" in options) {
    const runner = options.runner
    return { current: () => runner, availability: Stream.succeed(runner !== undefined) }
  }
  let made: { readonly provider: ModelProvider; readonly runner: ChatRunner } | undefined
  return {
    current: () => {
      const route = models.current()
      if (route === undefined) return undefined
      if (made?.provider !== route.provider) {
        made = { provider: route.provider, runner: options.runnerFor(route) }
      }
      return made.runner
    },
    availability: models.changes.pipe(Stream.map((route) => route !== undefined))
  }
}

export interface AgentRunScheduler {
  readonly run: <A, E, R>(
    scheduling: ChatRunScheduling,
    effect: Effect.Effect<A, E, R>,
    identity?: { readonly runId: string; readonly sessionId: string }
  ) => Effect.Effect<A, E, R>
}

export const makeAgentRunScheduler = (): AgentRunScheduler => {
  const barriers = new Map<string, { readonly semaphore: Semaphore.Semaphore; users: number }>()
  return {
    run: (scheduling, effect, identity) =>
      Effect.suspend(() => {
        const startedAt = performance.now()
        let acquiredAt: number | undefined
        const execute = Effect.suspend(() => {
          acquiredAt = performance.now()
          return effect.pipe(Effect.withSpan("ChatAgentRun.execute"))
        })
        const scheduled =
          scheduling.kind === CHAT_RUN_SCHEDULING.unrestricted
            ? execute
            : Effect.acquireUseRelease(
                Effect.sync(() => {
                  const existing = barriers.get(scheduling.treeRootSessionId)
                  const barrier = existing ?? {
                    semaphore: Semaphore.makeUnsafe(scheduling.maxConcurrentAgents),
                    users: 0
                  }
                  if (existing === undefined) barriers.set(scheduling.treeRootSessionId, barrier)
                  barrier.users += 1
                  return barrier
                }),
                (barrier) =>
                  barrier.semaphore
                    .resize(scheduling.maxConcurrentAgents)
                    .pipe(Effect.andThen(barrier.semaphore.withPermit(execute))),
                (barrier) =>
                  Effect.sync(() => {
                    barrier.users -= 1
                    if (barrier.users === 0) barriers.delete(scheduling.treeRootSessionId)
                  })
              )
        if (identity === undefined) return scheduled
        return scheduled.pipe(
          Effect.onExit((exit) =>
            Effect.flatMap(Diagnostics, (diagnostics) => {
              const finishedAt = performance.now()
              const elapsed = (since: number) => Math.max(0, Math.round(finishedAt - since))
              let outcome: "completed" | "interrupted" | "failed" = "failed"
              if (Exit.isSuccess(exit)) outcome = "completed"
              else if (Exit.hasInterrupts(exit)) outcome = "interrupted"
              return diagnostics.operational({
                code: "chat.agent_run_timing",
                severity: "info",
                ...identity,
                waitMs:
                  acquiredAt === undefined
                    ? elapsed(startedAt)
                    : Math.max(0, Math.round(acquiredAt - startedAt)),
                execution:
                  acquiredAt === undefined
                    ? { kind: RUN_EXECUTION.neverAcquired }
                    : { kind: RUN_EXECUTION.acquired, ms: elapsed(acquiredAt) },
                outcome
              })
            })
          )
        )
      })
  }
}

export interface PendingArrivals {
  readonly notify: (runId: string) => void
  readonly wait: (runId: string, signal: AbortSignal) => Promise<void>
}

export const makePendingArrivals = (): PendingArrivals => {
  const waiters = new Map<string, Set<() => void>>()
  return {
    notify: (runId) => {
      const current = waiters.get(runId)
      if (current === undefined) return
      waiters.delete(runId)
      for (const wake of current) wake()
    },
    wait: (runId, signal) =>
      new Promise<void>((resolve) => {
        if (signal.aborted) return
        const set = waiters.get(runId) ?? new Set<() => void>()
        const wake = (): void => {
          signal.removeEventListener("abort", forget)
          resolve()
        }
        const forget = (): void => {
          set.delete(wake)
          if (set.size === 0 && waiters.get(runId) === set) waiters.delete(runId)
        }
        set.add(wake)
        waiters.set(runId, set)
        signal.addEventListener("abort", forget, { once: true })
      })
  }
}

type StopResult =
  | { readonly kind: "cancelled"; readonly runId: string }
  | { readonly kind: "no_active"; readonly notFound: ChatMessageError }

const STOPPED_OUTPUT_WAIT_MS = 2_000

interface Stopping {
  readonly runId: string
  readonly kept: Promise<StoppedOutput>
}

const stopRun = Effect.fn("ChatMessage.stopRun")(function* (
  deps: {
    readonly store: Pick<ChatWriteStore["Service"], "stopEndedWork">
    readonly cancelAgent: (input: {
      readonly runId: string
    }) => Effect.Effect<void, ChatMessageFailure>
  },
  input: RunCancelTarget,
  active: Effect.Effect<Pick<ChatWriteCancelResult, "runId">, ChatMessageFailure>
): Effect.fn.Return<{ readonly runId: string }, ChatMessageFailure> {
  const stopped: StopResult = yield* active.pipe(
    Effect.map((run): StopResult => ({ kind: "cancelled", runId: run.runId })),
    Effect.catch((error) =>
      error instanceof ChatMessageError && error.reason === CHAT_MESSAGE_FAILURE.not_found
        ? Effect.succeed<StopResult>({ kind: "no_active", notFound: error })
        : Effect.fail(error)
    )
  )
  const ended =
    stopped.kind === "no_active" || input.sessionId !== undefined
      ? yield* deps.store.stopEndedWork(input).pipe(Effect.mapError(mapWriteError))
      : { runIds: [], descendantRunIds: [] }
  for (const descendant of ended.descendantRunIds) yield* deps.cancelAgent({ runId: descendant })
  if (stopped.kind === "cancelled") return { runId: stopped.runId }
  const [runId] = ended.runIds
  if (runId === undefined) return yield* Effect.fail(stopped.notFound)
  return { runId }
})

export interface Cancellation {
  readonly requestCancellation: (
    input: RunCancelTarget
  ) => Effect.Effect<{ readonly runId: string }, ChatMessageFailure>
  readonly cancelAgent: (input: {
    readonly runId: string
  }) => Effect.Effect<void, ChatMessageFailure>
  readonly stopRuns: (runIds: ReadonlyArray<string>) => Effect.Effect<void, ChatMessageFailure>
}

export const makeCancellation = ({
  store,
  terminals,
  runs,
  serverScope,
  fibers,
  lifecycle,
  activeRuns,
  heldBackground
}: {
  readonly store: Pick<
    ChatWriteStore["Service"],
    "requestCancel" | "cancel" | "recordLateOutcome" | "stopEndedWork"
  >
  readonly terminals: Pick<TerminalSessions["Service"], "stopRuns">
  readonly runs: Pick<RunQueries["Service"], "get">
  readonly serverScope: Scope.Scope
  readonly fibers: FiberMap.FiberMap<string, void, unknown>
  readonly lifecycle: Semaphore.Semaphore
  readonly activeRuns: Map<string, ActiveRun>
  readonly heldBackground: HeldBackground
}): Cancellation => {
  const fenceAndAbort = (input: RunCancelTarget) =>
    lifecycle.withPermit(
      Effect.gen(function* () {
        const fenced = yield* store.requestCancel(input).pipe(Effect.mapError(mapWriteError))
        const runIds = [fenced.runId, ...fenced.descendantRunIds]
        terminals.stopRuns(runIds)
        const handoff = (runId: string): Promise<StoppedOutput> => {
          const live = activeRuns.get(runId)
          if (live === undefined) return Promise.resolve(NOTHING_KEPT)
          const kept = live.stop.claim()
          live.controller.abort()
          return kept
        }
        return {
          root: { runId: fenced.runId, kept: handoff(fenced.runId) },
          descendants: fenced.descendantRunIds.map((runId) => ({ runId, kept: handoff(runId) }))
        }
      })
    )

  const collect = (stopping: {
    readonly root: Stopping
    readonly descendants: ReadonlyArray<Stopping>
  }) =>
    Effect.promise(async () => {
      const deadline = Promise.withResolvers<StoppedOutput>()
      const timer = after(STOPPED_OUTPUT_WAIT_MS, () => deadline.resolve(NOTHING_KEPT))
      const settle = async (run: Stopping) => ({
        runId: run.runId,
        output: await Promise.race([run.kept, deadline.promise])
      })
      try {
        const [root, descendants] = await Promise.all([
          settle(stopping.root),
          Promise.all(stopping.descendants.map(settle))
        ])
        return { root, descendants }
      } finally {
        timer.cancel()
      }
    })

  const keepLateResult = (runId: string, output: StoppedOutput) =>
    output.result === undefined
      ? Effect.void
      : store.recordLateOutcome({ runId, result: output.result }).pipe(
          Effect.catchCause((cause) =>
            Effect.logError("Could not retain the cancelled Run's observed result", {
              runId,
              cause
            })
          )
        )

  const terminalize = (
    root: { readonly runId: string; readonly output: StoppedOutput },
    descendants: ReadonlyArray<{ readonly runId: string; readonly output: StoppedOutput }>
  ) =>
    lifecycle.withPermit(
      Effect.gen(function* () {
        const ended = yield* store.cancel({ runId: root.runId }, root.output.messages).pipe(
          Effect.tap(() => keepLateResult(root.runId, root.output)),
          Effect.mapError(mapWriteError),
          Effect.result
        )
        for (const { runId, output } of descendants) {
          yield* store.cancel({ runId }, output.messages).pipe(
            Effect.andThen(keepLateResult(runId, output)),
            Effect.catch((cause) =>
              cause instanceof ChatWriteError && cause.reason === CHAT_WRITE_FAILURE.not_found
                ? Effect.void
                : Effect.logWarning("Descendant cancellation remains pending", { runId, cause })
            )
          )
        }
        const runIds = [root.runId, ...descendants.map(({ runId }) => runId)]
        yield* stopHeldOfEndedRuns(heldBackground, runs, runIds)
        for (const runId of runIds) {
          activeRuns.delete(runId)
          yield* Effect.forkIn(FiberMap.remove(fibers, runId), serverScope)
        }
        return yield* Effect.fromResult(ended)
      })
    )

  const fenceAndStop = Effect.fn("ChatMessage.fenceAndStop")(function* (
    input: RunCancelTarget
  ): Effect.fn.Return<ChatWriteCancelResult, ChatMessageFailure> {
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const kept = yield* collect(yield* fenceAndAbort(input))
        return yield* terminalize(kept.root, kept.descendants)
      })
    )
  })

  const requestCancellation = (input: RunCancelTarget) =>
    stopRun({ store, cancelAgent }, input, fenceAndStop(input))

  const cancelAgent: (input: {
    readonly runId: string
  }) => Effect.Effect<void, ChatMessageFailure> = Effect.fn("ChatMessage.cancelAgent")(
    function* (input: { readonly runId: string }) {
      yield* requestCancellation(input).pipe(
        Effect.catch((error) =>
          error instanceof ChatMessageError && error.reason === CHAT_MESSAGE_FAILURE.not_found
            ? Effect.void
            : Effect.fail(error)
        ),
        Effect.asVoid
      )
    }
  )

  const stopRuns = Effect.fn("ChatMessage.stopRuns")(function* (runIds: ReadonlyArray<string>) {
    for (const runId of runIds) yield* cancelAgent({ runId })
    heldBackground.stop(runIds)
    terminals.stopRuns(runIds)
  })

  return { requestCancellation, cancelAgent, stopRuns }
}

export interface PreparedSend {
  readonly input: ChatSendInput
  readonly assistantMessageId: string
  readonly started: ChatWriteReceiveResult
}

export const makePrepare = ({
  store,
  workStore,
  chatRunner,
  scheduleNaming,
  outputs
}: {
  readonly store: ChatWriteStore["Service"]
  readonly workStore: WorkStore["Service"]
  readonly chatRunner: ChatRunnerSource
  readonly scheduleNaming: (input: ChatSendInput) => Effect.Effect<void>
  readonly outputs?: Pick<ManagedOutputWriter, "localizeUserMessage"> | undefined
}): ((
  input: ChatSendInput,
  admittedWith?: ReadonlyArray<string>
) => Effect.Effect<Effect.Effect<PreparedSend, ChatMessageFailure>, ChatMessageFailure>) =>
  Effect.fn("ChatMessage.prepare")(function* (
    input: ChatSendInput,
    admittedWith?: ReadonlyArray<string>
  ) {
    yield* validateInput(input)
    if (chatRunner.current() === undefined) {
      return yield* new ChatMessageError({
        reason: "unavailable",
        message: "Chat model runner is not configured"
      })
    }
    yield* workStore.stopSpent({ sessionId: input.sessionId }).pipe(
      Effect.mapError(
        (cause) =>
          new ChatMessageError({
            reason: "storage",
            message: "Could not check the chat's Task budget",
            sessionId: input.sessionId,
            cause
          })
      )
    )
    const baseMessage = yield* makeInputMessage(input)
    const localizedInput =
      outputs === undefined || input.sender !== undefined
        ? null
        : yield* Effect.tryPromise({
            try: () =>
              outputs.localizeUserMessage({
                sessionId: input.sessionId,
                messageId: input.clientId,
                text: input.message
              }),
            catch: (cause) => cause
          }).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("Could not localize oversized user message", {
                sessionId: input.sessionId,
                cause
              }).pipe(Effect.as(null))
            )
          )
    const message =
      localizedInput !== null && localizedInput.status === "localized"
        ? {
            ...baseMessage,
            managed_input: {
              ref: managedOutputHandle(localizedInput.descriptor),
              source: localizedInput.descriptor.ref,
              bytes: localizedInput.descriptor.bytes,
              preview: localizedInput.content
            }
          }
        : baseMessage
    const assistantMessageId = randomUUID()
    const commit = yield* store
      .prepareReceive({
        sessionId: input.sessionId,
        clientId: input.clientId,
        requestHash: requestHash(input),
        assistantMessageId,
        message,
        ...(input.approvalReply === undefined ? {} : { approvalReply: input.approvalReply }),
        wake: input.wake ?? true,
        ...(input.approvalMode === undefined ? {} : { approvalMode: input.approvalMode }),
        ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
        ...(input.deliveryId === undefined ? {} : { deliveryId: input.deliveryId }),
        ...(admittedWith === undefined ? {} : { admittedWith }),
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
        ...(input.modelRole === undefined ? {} : { modelRole: input.modelRole }),
        ...(input.announce === undefined ? {} : { announce: true }),
        ...(input.fromQueue === undefined ? {} : { fromQueue: true }),
        ...(input.opensOnboarding === undefined ? {} : { opensOnboarding: true }),
        ...(input.continuesTask === undefined ? {} : { continuesTask: input.continuesTask }),
        ...(input.reactionWake === undefined ? {} : { reactionWake: input.reactionWake }),
        ...(input.capture === undefined
          ? {}
          : {
              capture: {
                via: input.capture,
                note: input.message,
                screenshot: (input.images?.length ?? 0) > 0
              }
            })
      })
      .pipe(Effect.mapError(mapWriteError))
    return commit.pipe(
      Effect.mapError(mapWriteError),
      Effect.tap(() => scheduleNaming(input)),
      Effect.map((started) => ({ input, assistantMessageId, started }))
    )
  })

export const makeStartAutomation = ({
  store,
  lifecycle,
  accepting,
  chatRunner,
  launchStarted
}: {
  readonly store: ChatWriteStore["Service"]
  readonly lifecycle: Semaphore.Semaphore
  readonly accepting: Effect.Effect<void, ChatMessageError>
  readonly chatRunner: ChatRunnerSource
  readonly launchStarted: (
    input: Pick<ChatSendInput, "sessionId" | "clientId" | "approvalReply">,
    assistantMessageId: string,
    started: ChatWriteReceiveResult
  ) => Effect.Effect<ChatSendReceipt, ChatMessageFailure>
}): ((input: ChatAutomationStartInput) => Effect.Effect<ChatSendReceipt, ChatMessageFailure>) =>
  Effect.fn("ChatMessage.startAutomation")(function* (input: ChatAutomationStartInput) {
    if (input.prompt.trim().length === 0) {
      return yield* new ChatMessageError({
        reason: "invalid",
        message: "An Automation requires a prompt",
        sessionId: input.sessionId
      })
    }
    if (chatRunner.current() === undefined) {
      return yield* new ChatMessageError({
        reason: "unavailable",
        message: "Chat model runner is not configured"
      })
    }
    const message = yield* makeAutomationMessage(input)
    const assistantMessageId = randomUUID()
    const commit = yield* store
      .prepareReceive({
        sessionId: input.sessionId,
        clientId: input.clientId,
        requestHash: automationRequestHash(input),
        assistantMessageId,
        message,
        wake: true,
        approvalMode: "ask",
        automation: input.automation,
        automationContextMode: input.contextMode,
        automationLease: input.lease,
        ...(input.handlerItem === undefined ? {} : { handlerItem: input.handlerItem }),
        automationPrompt: input.prompt,
        ...(input.modelId === undefined ? {} : { modelId: input.modelId }),
        ...(input.modelRole === undefined ? {} : { modelRole: input.modelRole })
      })
      .pipe(Effect.mapError(mapWriteError))
    return yield* Effect.uninterruptible(
      lifecycle.withPermit(
        Effect.gen(function* () {
          yield* accepting
          const started = yield* commit.pipe(Effect.mapError(mapWriteError))
          return yield* launchStarted(input, assistantMessageId, started)
        })
      )
    )
  })

interface ResolveToolInput extends Omit<ToolDecisionFields, "alternative"> {
  readonly edits?: ApprovalEditsInput
  readonly alternative?: ApprovalAlternativeInput
}

export const makeResolveTool = ({
  store,
  toolStore,
  fibers,
  lifecycle,
  chatRunner,
  launch
}: {
  readonly store: ChatWriteStore["Service"]
  readonly toolStore: ToolExecutionStore["Service"]
  readonly fibers: FiberMap.FiberMap<string, void, unknown>
  readonly lifecycle: Semaphore.Semaphore
  readonly chatRunner: ChatRunnerSource
  readonly launch: (run: ChatWriteResume) => Effect.Effect<void>
}): ((input: ResolveToolInput) => Effect.Effect<{ readonly status: "ok" }, ChatMessageFailure>) =>
  Effect.fn("ChatMessage.resolveTool")(function* (input: ResolveToolInput) {
    return yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const active = yield* FiberMap.get(fibers, input.runId)
        if (Option.isSome(active)) yield* Fiber.await(active.value)
        return yield* lifecycle.withPermit(
          Effect.gen(function* () {
            const resolution = yield* toolStore
              .resolve({
                runId: input.runId,
                toolCallId: input.toolId,
                feedback: input.result,
                ...(input.approved === undefined ? {} : { approved: input.approved }),
                ...(input.grantStanding === undefined
                  ? {}
                  : { grantStanding: input.grantStanding }),
                ...(input.grantList === undefined ? {} : { grantList: input.grantList }),
                ...(input.attachFolderToSpace === undefined
                  ? {}
                  : { attachFolderToSpace: input.attachFolderToSpace }),
                ...(input.edits === undefined ? {} : { edits: input.edits }),
                ...(input.alternative === undefined ? {} : { alternative: input.alternative }),
                ...(input.askedAt === undefined ? {} : { askedAt: input.askedAt }),
                ...(input.commandId === undefined ? {} : { commandId: input.commandId })
              })
              .pipe(Effect.mapError(mapToolStoreError))
            if (resolution.ready && chatRunner.current() !== undefined) {
              const claimed = yield* store
                .claimResume(resolution.runId)
                .pipe(Effect.mapError(mapWriteError))
              if (claimed !== null) yield* launch(claimed)
            }
            return { status: "ok" } satisfies ChatAcknowledgementReceipt
          })
        )
      })
    )
  })

export const makeDetachedRun = ({
  runServices,
  runs,
  chatRunner,
  toolHost
}: {
  readonly runServices: Context.Context<RunServices>
  readonly runs: RunQueries["Service"]
  readonly chatRunner: ChatRunnerSource
  readonly toolHost: () => ToolHost
}): ((input: {
  readonly sessionId: string
  readonly runId: string
}) => Effect.Effect<ServerToolRun, ChatMessageError>) =>
  Effect.fn("ChatMessage.detachedRun")(function* (input: {
    readonly sessionId: string
    readonly runId: string
  }): Effect.fn.Return<ServerToolRun, ChatMessageError> {
    if (chatRunner.current() === undefined) {
      return yield* new ChatMessageError({
        reason: "unavailable",
        message: "Chat model runner is not configured",
        sessionId: input.sessionId
      })
    }
    const policy = yield* runs.get(input.runId).pipe(
      Effect.flatMap(runPolicyOf),
      Effect.mapError(
        (cause) =>
          new ChatMessageError({
            reason: "unavailable",
            message: "The Run's captured policy is unavailable",
            sessionId: input.sessionId,
            cause
          })
      )
    )
    const tools = yield* makeDurableTools(toolHost(), {
      sessionId: input.sessionId,
      runId: input.runId,
      signal: AbortSignal.any([]),
      eventSequence: { value: undefined }
    }).pipe(Effect.provideContext(runServices))
    const authority = yield* boundAuthority(runs, input)
    const store = Context.get(runServices, ChatWriteStore)
    return {
      sessionId: input.sessionId,
      runId: input.runId,
      policy,
      authority,
      modelUsage: {
        admit: (sampleId) =>
          Effect.runPromise(store.admitScriptModelRequest(input.runId, sampleId)),
        record: (sample) =>
          Effect.runPromise(store.recordModelUsage({ runId: input.runId, ...sample }))
      },
      approvalMode: runApprovalMode(policy),
      executeTool: tools.execute,
      executeDetachedTool: tools.executeDetached,
      spawnAgent: tools.spawnAgent,
      cancelAgent: tools.cancelAgent,
      sendMessage: tools.sendMessage,
      detachedRun: tools.detachedRun,
      emitToolProgress: tools.emitToolProgress,
      emitToolOutput: tools.emitToolOutput,
      declareEffectTarget: tools.declareEffectTarget
    } satisfies ServerToolRun
  })

const STRANDED_RUN_SWEEP_INTERVAL = "1 minute"

const resumeRun = Effect.fn("ChatMessage.resumeRun")(function* (
  runId: string,
  launch: (run: ChatWriteResume) => Effect.Effect<void>
): Effect.fn.Return<void, ChatMessageFailure, ChatWriteStore> {
  const store = yield* ChatWriteStore
  const claimed = yield* store.claimResume(runId).pipe(
    Effect.catchTag("ChatWriteError", (error) =>
      error.reason === STORE_REASON.corrupt
        ? store
            .fail({
              runId,
              code: "runner_error",
              message: `This run could not resume: ${error.message}`
            })
            .pipe(Effect.as(null))
        : Effect.fail(error)
    ),
    Effect.mapError(mapWriteError)
  )
  if (claimed !== null) yield* launch(claimed)
})

export const startRunRecovery = Effect.fn("ChatMessage.runRecovery")(function* (input: {
  readonly lifecycle: Semaphore.Semaphore
  readonly launch: (run: ChatWriteResume) => Effect.Effect<void>
  readonly continueTask: (input: TaskContinuationInput) => Effect.Effect<void>
  readonly runsEnded: (runIds: ReadonlyArray<string>) => Effect.Effect<void>
  readonly ownedRunIds: () => ReadonlyArray<string>
  readonly available: () => boolean
  readonly availability: Stream.Stream<boolean>
  readonly wake: Stream.Stream<unknown>
}): Effect.fn.Return<void, never, ChatWriteStore | WorkStore | Scope.Scope> {
  const store = yield* ChatWriteStore
  const workStore = yield* WorkStore
  const serverScope = yield* Scope.Scope
  const resumeReady = input.lifecycle
    .withPermit(
      Effect.gen(function* () {
        const runIds = yield* store.listResumable().pipe(Effect.mapError(mapWriteError))
        for (const runId of runIds) {
          yield* resumeRun(runId, input.launch).pipe(
            Effect.catchCause((cause) =>
              Effect.logError("Could not resume Chat run", {
                runId,
                cause: Cause.pretty(cause)
              })
            ),
            Effect.ensuring(input.runsEnded([runId]))
          )
        }
      })
    )
    .pipe(Effect.catchCause((cause) => Effect.logError("Could not resume ready Chat runs", cause)))
  const kickIdleTasks = (bootStamp: string) =>
    workStore.idleInChat().pipe(
      Effect.flatMap((steps) =>
        Effect.forEach(
          steps,
          (step) => input.continueTask({ itemId: step.itemId, sourceId: `boot:${bootStamp}` }),
          { discard: true }
        )
      ),
      Effect.catchCause((cause) => Effect.logError("Could not continue idle in-chat Tasks", cause))
    )
  const onArrival = input.availability.pipe(
    Stream.changes,
    Stream.filter((available) => available),
    Stream.runForEach(() =>
      Effect.sync(() => currentIso()).pipe(
        Effect.flatMap((stamp) => resumeReady.pipe(Effect.andThen(kickIdleTasks(stamp))))
      )
    )
  )
  yield* Effect.forkIn(onArrival, serverScope)
  yield* Effect.forkIn(
    input.wake.pipe(
      Stream.runForEach(() => Effect.suspend(() => (input.available() ? resumeReady : Effect.void)))
    ),
    serverScope
  )

  const sweep = input.lifecycle
    .withPermit(
      Effect.gen(function* () {
        const closed = yield* store.interruptStranded({
          ownedRunIds: input.ownedRunIds()
        })
        if (closed.length > 0) {
          yield* Effect.logWarning("Closed Chat runs left without an executor", {
            runIds: closed
          })
        }
        yield* input.runsEnded(closed)
      })
    )
    .pipe(Effect.andThen(resumeReady))
  const sweepStranded = timerSleep(STRANDED_RUN_SWEEP_INTERVAL).pipe(
    Effect.andThen(Effect.suspend(() => (input.available() ? sweep : Effect.void))),
    Effect.catchCause((cause) => Effect.logWarning("Could not sweep stranded Chat runs", cause)),
    Effect.forever
  )
  yield* Effect.forkIn(sweepStranded, serverScope)
})
