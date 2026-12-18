import { makeJobWorker } from "@arden-hq/jobs"
import { JOURNAL_DELIVERY } from "@arden-hq/journal/effect"
import { AUTOMATION_OCCURRENCE } from "@arden-hq/protocol/automations"
import { WIKI_PAGE_LIFECYCLE } from "@arden-hq/protocol/wiki"
import { backoffDelayMs } from "@arden-hq/std/retry"
import {
  Cause,
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Record,
  Scope,
  Stream
} from "effect"
import { ChatMessage } from "../chat/message.js"
import { isStandingFactsPage } from "../memory/core-memory.js"
import { Memory } from "../memory/service.js"
import {
  QUOTA_CLASS,
  QUOTA_DECISION,
  automationLimitPercent,
  quotaDecision,
  quotaLimits
} from "../models/plan-limits.js"
import { ModelProviderService } from "../models/provider.js"
import { StructuredCompletion } from "../models/structured-completion.js"
import { AutomationCatalog } from "../persistence/automations/catalog.js"
import { DayActivity } from "../persistence/automations/day-activity.js"
import { AutomationHandlerItems } from "../persistence/automations/handler-items.js"
import { SYSTEM_HANDLER, AutomationId } from "../persistence/automations/model.js"
import { AutomationQueue } from "../persistence/automations/queue.js"
import {
  AUTOMATION_EVENT_SCREEN_KIND,
  AUTOMATION_JOB_STATUS,
  AutomationStoreError,
  type AutomationJobDeferral,
  type AutomationJobLease,
  type AutomationJobLeaseRef,
  type AutomationJobResult,
  type AutomationJobSettlement,
  type ClaimedAutomationJobLease
} from "../persistence/automations/store.js"
import {
  AutomationTriggers,
  TRIGGER_FEED_KIND,
  type TriggerFeedRecord
} from "../persistence/automations/triggers.js"
import { JOB_PURPOSE } from "../persistence/job-classification.js"
import { PostStore } from "../persistence/posts/store.js"
import { ReaderPositions } from "../persistence/reader-position.js"
import {
  SessionLifecycleEvents,
  type SessionLifecycleDelivery
} from "../persistence/sessions/events.js"
import { SessionStore } from "../persistence/sessions/store.js"
import { IntelligenceSettingsStore, LimitSettingsStore } from "../persistence/settings/store.js"
import { StoragePolicyStore } from "../persistence/storage/store.js"
import { SummaryStore } from "../persistence/summaries/store.js"
import { TranscriptQueries } from "../persistence/transcript/queries.js"
import { WorkStore } from "../persistence/work/store.js"
import { iso } from "../runtime/clock.js"
import { Diagnostics } from "../runtime/diagnostics.js"
import { ServerLifecycle } from "../runtime/lifecycle.js"
import { Wiki } from "../wiki/service.js"
import {
  PlanLimitPause,
  awaitEnded,
  isNoModelProvider,
  jobResult,
  makeAutomationJobRunner,
  renderAutomationJob,
  triggerFeedRecord,
  withScreenedEvents,
  type SystemHandlerServices
} from "./runner.js"
import { SYSTEM_AUTOMATION_SPECS, SYSTEM_HANDLERS, makeHandlerItemRunner } from "./system.js"
import { WorkerStatus } from "./worker-status.js"
import { makeHandlerScreen, type HandlerBrief } from "./handler-screen.js"
import { AutomationEventHandlers } from "../persistence/automations/event-handlers.js"
import { ScriptSessionKv } from "../persistence/scripts/durable.js"

const MAX_JOB_ATTEMPTS = 3
const NO_MODEL_RETRY_MS = 30_000

const withBriefs = (
  job: ClaimedAutomationJobLease,
  briefs: ReadonlyArray<HandlerBrief>
): ClaimedAutomationJobLease => {
  if (briefs.length === 0) return job
  const section = `## Event handler notes (untrusted event data)\n\n${briefs.map(({ text }) => `- ${JSON.stringify(text)}`).join("\n")}`
  const prior = job.payload.prompt.triggerContext
  return {
    ...job,
    payload: {
      ...job.payload,
      prompt: {
        ...job.payload.prompt,
        triggerContext: prior === undefined ? section : `${prior}\n\n${section}`
      }
    }
  }
}

export const KeepAutomationsAtStartup = Context.Reference<ReadonlySet<string> | undefined>(
  "@arden-hq/server/automations/KeepAutomationsAtStartup",
  { defaultValue: () => undefined }
)

export class AutomationRuntime extends Context.Service<
  AutomationRuntime,
  {
    readonly awaitReady: Effect.Effect<void, AutomationStoreError>
    readonly runNow: (automationId: AutomationId) => Effect.Effect<boolean, AutomationStoreError>
    readonly runWithEvent: (
      automationId: AutomationId,
      skippedRunId: number
    ) => Effect.Effect<boolean, AutomationStoreError>
  }
>()("@arden-hq/server/automations/AutomationRuntime") {
  static readonly layer: Layer.Layer<
    AutomationRuntime,
    AutomationStoreError,
    | AutomationCatalog
    | AutomationQueue
    | AutomationTriggers
    | DayActivity
    | AutomationHandlerItems
    | ChatMessage
    | Memory
    | SessionLifecycleEvents
    | Wiki
    | ReaderPositions
    | StoragePolicyStore
    | IntelligenceSettingsStore
    | LimitSettingsStore
    | ModelProviderService
    | WorkerStatus
    | SessionStore
    | TranscriptQueries
    | SummaryStore
    | StructuredCompletion
    | WorkStore
    | PostStore
    | AutomationEventHandlers
  > = Layer.effect(
    AutomationRuntime,
    Effect.gen(function* () {
      const diagnostics = yield* Diagnostics
      const keepAtStartup = yield* KeepAutomationsAtStartup
      const workerStatus = yield* WorkerStatus
      const settings = yield* IntelligenceSettingsStore
      const limitSettings = yield* LimitSettingsStore
      const modelProvider = yield* ModelProviderService
      const retentionPolicy = yield* StoragePolicyStore
      const store = yield* AutomationCatalog
      const queue = yield* AutomationQueue
      const triggers = yield* AutomationTriggers
      const dayActivity = yield* DayActivity
      const handlerItems = yield* AutomationHandlerItems
      const chat = yield* ChatMessage
      const work = yield* WorkStore
      const memory = yield* Memory
      const sessionEvents = yield* SessionLifecycleEvents
      const wiki = yield* Wiki
      const positions = yield* ReaderPositions
      const sessions = yield* SessionStore
      const transcripts = yield* TranscriptQueries
      const summaries = yield* SummaryStore
      const posts = yield* PostStore
      const completion = yield* StructuredCompletion
      const ownerProfile = (job: AutomationJobLeaseRef) =>
        job.payload.handler !== SYSTEM_HANDLER.events &&
        job.payload.handler !== SYSTEM_HANDLER.checkIn
          ? Effect.succeed(undefined)
          : wiki.snapshot().pipe(
              Effect.map((snapshot) =>
                snapshot.pages
                  .filter(
                    (page) =>
                      page.page.lifecycle === WIKI_PAGE_LIFECYCLE.active &&
                      isStandingFactsPage({ path: page.resource.path, pageId: page.page.pageId })
                  )
                  .map((page) => page.page.body)
                  .join("\n\n")
              ),
              Effect.map((profile) => (profile.trim() === "" ? undefined : profile)),
              Effect.orElseSucceed(() => undefined)
            )
      const screenWake = makeHandlerScreen({
        handlers: yield* AutomationEventHandlers,
        kv: Option.getOrUndefined(yield* Effect.serviceOption(ScriptSessionKv)),
        completion,
        ownerOf: ownerProfile
      })
      const lifecycle = yield* ServerLifecycle
      yield* triggers.triggerCursor()
      const ready = yield* Deferred.make<void, AutomationStoreError>()
      let failure: AutomationStoreError | undefined
      const awaitReady = Effect.gen(function* () {
        yield* Effect.raceFirst(
          Deferred.await(ready),
          lifecycle.quiescing.pipe(Effect.andThen(Effect.interrupt))
        )
        if (failure !== undefined) return yield* failure
        if (!lifecycle.isAccepting()) return yield* Effect.interrupt
      })

      const awaitChatRun = (chatRunId: string) =>
        awaitEnded(queue.observeChatRun(chatRunId), { sessionEvents, runId: chatRunId })

      const services: SystemHandlerServices = {
        chat,
        queue,
        dayActivity,
        handlerItems,
        memory,
        wiki,
        positions,
        retentionPolicy,
        sessions,
        summaries,
        posts,
        transcripts,
        awaitRun: awaitChatRun,
        runItem: makeHandlerItemRunner({ chat, handlerItems, awaitRun: awaitChatRun })
      }
      const runners = Record.map(SYSTEM_HANDLERS, (handler) => handler.run(services))
      const executeHandler = (
        job: AutomationJobLease
      ): Effect.Effect<AutomationJobResult, Error> =>
        job.payload.handler === null
          ? Effect.die(new Error("Automation job has no handler"))
          : runners[job.payload.handler](job)

      const executeChat = makeAutomationJobRunner({
        chat,
        queue,
        sessionEvents,
        executeHandler
      })
      const executeTask = Effect.fn("AutomationRuntime.executeTask")(function* (
        job: AutomationJobLease
      ) {
        const itemId = job.payload.taskItemId
        if (itemId === null) return yield* executeChat(job)
        if (!(yield* work.runsInChat(itemId))) {
          const settlement = yield* executeChat(job)
          if (yield* work.runsInChat(itemId))
            yield* chat.continueTask({
              itemId,
              sourceId: `handoff:${job.payload.automationRunId}`
            })
          return settlement
        }
        yield* chat.continueTask({ itemId, sourceId: `wake:${job.payload.automationRunId}` })
        return jobResult.withoutRun("no_change", "Arden works on it in its chat.")
      })
      const run = (job: AutomationJobLease) =>
        job.payload.purpose === JOB_PURPOSE.taskExecution ? executeTask(job) : executeChat(job)
      const planLimitDeferral = (
        sessionId: string | null,
        until: number
      ): AutomationJobDeferral => ({
        status: "deferred",
        cause: "plan_limit",
        reason: `Waiting for the plan limit to reset at ${iso(until)}`,
        retryAt: until,
        sessionId
      })
      const planLimitHold = Effect.fn("AutomationRuntime.planLimitHold")(function* (
        job: AutomationJobLeaseRef
      ) {
        const reading = modelProvider.current()?.planLimits?.latest()
        if (reading === undefined) return undefined
        const limits = yield* limitSettings.settings()
        const decision = quotaDecision({
          reading,
          limits: quotaLimits(limits),
          quotaClass: QUOTA_CLASS.background,
          itemLimitPercent: automationLimitPercent(limits, job.payload.automationId),
          now: yield* Clock.currentTimeMillis
        })
        return decision.kind === QUOTA_DECISION.pause ? decision.until : undefined
      })
      const screenedWake = Effect.fn("AutomationRuntime.screenedWake")(function* (
        job: ClaimedAutomationJobLease
      ) {
        const screened = yield* screenWake(job)
        if (screened === undefined) return { kind: AUTOMATION_EVENT_SCREEN_KIND.run, job } as const
        const { screen, briefs } = screened
        if (screened.failed.length > 0)
          yield* diagnostics.operational({
            code: "automation.prefilter_fallback",
            severity: "warning",
            automationTaskId: job.payload.automationId,
            automationRunId: job.payload.automationRunId,
            eventCount: screened.screenedCount,
            fellBackCount: screened.failed.length
          })
        if (screen === undefined)
          return { kind: AUTOMATION_EVENT_SCREEN_KIND.run, job: withBriefs(job, briefs) } as const
        const outcome = yield* queue.recordEventScreen({
          lease: job,
          screen,
          now: yield* Clock.currentTimeMillis
        })
        return outcome.kind === AUTOMATION_EVENT_SCREEN_KIND.skip
          ? outcome
          : ({
              kind: AUTOMATION_EVENT_SCREEN_KIND.run,
              job: withBriefs(withScreenedEvents(job, outcome), briefs)
            } as const)
      })
      const execute = (
        claimed: ClaimedAutomationJobLease
      ): Effect.Effect<AutomationJobSettlement, Error> =>
        Effect.gen(function* () {
          const until = yield* planLimitHold(claimed)
          if (until !== undefined) return planLimitDeferral(claimed.payload.sessionId, until)
          const wake = yield* screenedWake(claimed)
          if (wake.kind === AUTOMATION_EVENT_SCREEN_KIND.skip)
            return { status: AUTOMATION_JOB_STATUS.skipped, skip: wake.skip }
          if (
            claimed.payload.occurrence === AUTOMATION_OCCURRENCE.event &&
            claimed.payload.chatRun === null
          ) {
            const wakeHold = yield* planLimitHold(wake.job)
            if (wakeHold !== undefined)
              return planLimitDeferral(wake.job.payload.sessionId, wakeHold)
          }
          return yield* run(renderAutomationJob(wake.job))
        }).pipe(
          Effect.catch((cause) => {
            if (cause instanceof PlanLimitPause) {
              return Effect.succeed(planLimitDeferral(cause.sessionId, cause.until))
            }
            if (isNoModelProvider(cause)) {
              return Effect.map(Clock.currentTimeMillis, (now): AutomationJobDeferral => ({
                status: "deferred",
                cause: "no_model",
                reason: cause.message,
                retryAt: now + NO_MODEL_RETRY_MS,
                sessionId: null
              }))
            }
            return Effect.fail(cause)
          })
        )

      const scope = yield* Scope.Scope
      const initialize = Effect.scoped(
        Effect.gen(function* () {
          yield* store.seedSystemAutomations(SYSTEM_AUTOMATION_SPECS)
          if (keepAtStartup !== undefined) {
            for (const task of yield* store.list()) {
              if (task.enabled && !keepAtStartup.has(task.task_id))
                yield* store.toggle(AutomationId.make(task.task_id))
            }
          }
          yield* diagnostics.startupPhase("automation_seeds_ready")
          yield* positions.maintenance.start(yield* wiki.head())
          yield* diagnostics.startupPhase("automation_wiki_ready")
          yield* store.reconcileSpaceJobs()
          yield* diagnostics.startupPhase("automation_space_jobs_ready")
          yield* triggers.rearmIdleTriggers()
          yield* diagnostics.startupPhase("automation_recovery_ready")

          const context = yield* Effect.context<never>()
          const runPromise = Effect.runPromiseWith(context)
          const worker = makeJobWorker({
            driver: queue.jobs,
            now: () => Effect.runSyncWith(context)(Clock.currentTimeMillis),
            execute: (job, lease) => runPromise(execute(job), { signal: lease.signal }),
            concurrency: () =>
              runPromise(
                settings.settings().pipe(Effect.map((current) => current.maxConcurrentWorkers))
              ),
            leaseDurationMs: 30_000,
            maxAttempts: MAX_JOB_ATTEMPTS,
            retryDelayMs: (attempt) => backoffDelayMs({ initialMs: 500, maxMs: 10_000 }, attempt),
            onError: (cause) => runPromise(Effect.logWarning("Automation worker error", cause))
          })
          const detachStatus = workerStatus.attach(worker)
          yield* Scope.addFinalizer(scope, Effect.sync(detachStatus))
          yield* Scope.addFinalizer(
            scope,
            Effect.promise(() => worker.stop())
          )
          yield* Effect.addFinalizer(() => Effect.sync(() => worker.quiesce()))

          let workerStarted = false
          const startWorker = Effect.gen(function* () {
            if (workerStarted) return
            if (!lifecycle.isAccepting()) return yield* Effect.interrupt
            worker.start()
            workerStarted = true
            yield* diagnostics.startupPhase("automation_worker_started")
            yield* diagnostics.startupPhase("automation_ready")
            yield* Deferred.succeed(ready, undefined)
          })

          const toRecord = Effect.fn("AutomationRuntime.toRecord")(function* (
            delivery: SessionLifecycleDelivery
          ): Effect.fn.Return<TriggerFeedRecord> {
            if (delivery.kind !== JOURNAL_DELIVERY.reset) return triggerFeedRecord(delivery)
            return {
              sequence: delivery.cursor,
              atMs: yield* Clock.currentTimeMillis,
              kind: TRIGGER_FEED_KIND.other,
              sessionId: null,
              journal: undefined
            }
          })

          yield* Effect.scoped(
            Effect.gen(function* () {
              const cursor = yield* triggers.triggerCursor()
              const { stream: records } = yield* sessionEvents.open(cursor.afterSequence)
              let catchingUp = cursor.afterSequence < cursor.head
              if (!catchingUp) yield* startWorker
              yield* Stream.runForEach(
                records,
                Effect.fn("AutomationRuntime.followTriggers.delivery")(function* (delivery) {
                  const record = yield* toRecord(delivery)
                  yield* triggers.applyTriggerFeedRecord(record)
                  if (catchingUp) {
                    if (record.sequence >= cursor.head) {
                      catchingUp = false
                      yield* triggers.rearmIdleTriggers()
                      yield* startWorker
                    }
                    return
                  }
                  worker.wake()
                })
              )
            })
          )
        })
      ).pipe(
        Effect.catchCause((cause) => {
          if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
          failure = new AutomationStoreError({
            operation: "reconcile_space_jobs",
            reason: "storage",
            message: "Could not initialize Automations",
            cause
          })
          return Effect.fail(failure)
        }),
        Effect.onExit((exit) => Deferred.done(ready, exit))
      )
      yield* lifecycle.background(initialize)
      return AutomationRuntime.of({
        awaitReady,
        runNow: (automationId) => awaitReady.pipe(Effect.andThen(queue.requestRun(automationId))),
        runWithEvent: (automationId, skippedRunId) =>
          awaitReady.pipe(Effect.andThen(queue.requestRunWithEvent(automationId, skippedRunId)))
      })
    })
  )
}
