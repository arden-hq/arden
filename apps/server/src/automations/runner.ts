import {
  AUTOMATION_CHAT_CHOICE,
  AUTOMATION_CONTEXT_MODE,
  AUTOMATION_RUN_OUTCOME
} from "@arden-hq/protocol/automations"
import { LINK, SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { TRANSIENT_RUN_ERROR_CODES } from "@arden-hq/protocol/chat"
import type { Toolset } from "@arden-hq/loop"
import { Clock, Effect, Option } from "effect"
import type { ChatMessage } from "../chat/message.js"
import {
  CHAT_CONFLICT_KIND,
  CHAT_MESSAGE_FAILURE,
  ChatMessageConflictError,
  ChatMessageError,
  type ChatMessageFailure
} from "../chat/message-errors.js"
import type { RunCapability } from "../execution/policy.js"
import type { Memory } from "../memory/service.js"
import type { DayActivity } from "../persistence/automations/day-activity.js"
import {
  HANDLER_ITEM_PHASE,
  type HandlerItem,
  type HandlerItemData,
  type HandlerItemDataOf,
  type HandlerItemKind,
  type HandlerItemRef
} from "../persistence/automations/handler-item.js"
import type { AutomationHandlerItems } from "../persistence/automations/handler-items.js"
import {
  AUTOMATION_JOB_PROMPT,
  type AutomationJobPrompt
} from "../persistence/automations/job-prompt.js"
import {
  SYSTEM_HANDLER,
  type SystemAutomationSpec,
  type SystemHandlerId
} from "../persistence/automations/model.js"
import {
  AUTOMATION_BLOCKED_KIND,
  OBSERVED_RUN,
  type AutomationBlockedReport,
  type AutomationQueue,
  type TerminalAutomationChatRun
} from "../persistence/automations/queue.js"
import { JOB_RETRY_LADDER_MS } from "../persistence/automations/retry-ladders.js"
import {
  AUTOMATION_JOB_STATUS,
  jobHandlerItem,
  type AutomationJobLease,
  type AutomationJobOutcome,
  type AutomationJobPayload,
  type AutomationJobResult,
  type AutomationJobSettlement,
  type ClaimedAutomationJobLease,
  type HandlerItemOwnerId
} from "../persistence/automations/store.js"
import {
  feedsActivityTriggers,
  TRIGGER_FEED_KIND,
  type TriggerFeedRecord
} from "../persistence/automations/triggers.js"
import type { ChatSendReceipt } from "../persistence/chat/send-contracts.js"
import { JOB_PURPOSE } from "../persistence/job-classification.js"
import type { PostStore } from "../persistence/posts/store.js"
import type { ReaderPositions } from "../persistence/reader-position.js"
import { EXECUTION_OUTCOME } from "../persistence/runs/outcome-verdict.js"
import { AWAIT_RUN_DECISION, awaitRunState } from "../persistence/sessions/await-run.js"
import type {
  SessionLifecycleDelivery,
  SessionLifecycleEvents
} from "../persistence/sessions/events.js"
import {
  INTERNAL_LIFECYCLE_EVENT,
  RUN_SETTLED_STATUS
} from "../persistence/sessions/internal-events.js"
import type { SessionStore } from "../persistence/sessions/store.js"
import type { SpaceStore } from "../persistence/spaces/store.js"
import { ITEM_GIVE_UP } from "../persistence/sqlite/automation-auto-pause.js"
import { RUN_AUTHORITY_STATE } from "../persistence/sqlite/run-context.js"
import type { StoragePolicyStore } from "../persistence/storage/store.js"
import type { SummaryStore } from "../persistence/summaries/store.js"
import type { TranscriptQueries } from "../persistence/transcript/queries.js"
import { renderSpaceJobPrompt } from "../prompts/space-jobs.js"
import { iso } from "../runtime/clock.js"
import type { Wiki } from "../wiki/service.js"

const COLLISION_RETRY_DELAY_MS = 1_000

export type AutomationRunner = (
  job: AutomationJobLease
) => Effect.Effect<AutomationJobResult, Error>

export type AwaitAutomationRun = (runId: string) => Effect.Effect<TerminalAutomationChatRun, Error>

export type DescribedHandlerOutcome =
  | {
      readonly state: typeof EXECUTION_OUTCOME.finished | typeof EXECUTION_OUTCOME.silent
      readonly detail: null
      readonly blocked: null
    }
  | {
      readonly state: typeof EXECUTION_OUTCOME.cancelled | typeof EXECUTION_OUTCOME.failed
      readonly detail: string | null
      readonly blocked: null
    }
  | {
      readonly state: typeof EXECUTION_OUTCOME.blocked
      readonly detail: string
      readonly blocked: AutomationBlockedReport
    }

export type HandlerItemOutcome = DescribedHandlerOutcome & {
  readonly item: HandlerItem & { readonly runId: string }
  readonly result: string | null
}

export type HandlerItemRunner = (
  job: AutomationJobLease,
  item: HandlerItem
) => Effect.Effect<HandlerItemOutcome, Error>

export interface SystemHandlerServices {
  readonly chat: ChatMessage["Service"]
  readonly queue: AutomationQueue["Service"]
  readonly dayActivity: DayActivity["Service"]
  readonly handlerItems: AutomationHandlerItems["Service"]
  readonly memory: Memory["Service"]
  readonly wiki: Wiki["Service"]
  readonly positions: ReaderPositions["Service"]
  readonly retentionPolicy: StoragePolicyStore["Service"]
  readonly sessions: SessionStore["Service"]
  readonly summaries: SummaryStore["Service"]
  readonly posts: PostStore["Service"]
  readonly transcripts: TranscriptQueries["Service"]
  readonly awaitRun: AwaitAutomationRun
  readonly runItem: HandlerItemRunner
}

interface HandlerItemText {
  readonly kind: HandlerItemKind
  readonly text: (data: HandlerItemData) => string | undefined
}

const isItemKind = <K extends HandlerItemKind>(
  kind: K,
  data: HandlerItemData
): data is HandlerItemDataOf<K> => data.kind === kind

export const handlerItemText = <K extends HandlerItemKind>(
  kind: K,
  text: (data: HandlerItemDataOf<K>) => string
): HandlerItemText => ({
  kind,
  text: (data) => (isItemKind(kind, data) ? text(data) : undefined)
})

export interface SystemHandlerToolServices {
  readonly spaces: Pick<SpaceStore["Service"], "getByRef" | "list">
  readonly batchItems: ReadonlyArray<{ readonly itemId: string; readonly ref: string }>
  readonly hasNonItemEvents: boolean
  readonly listRunDrafts?: () => Effect.Effect<ReadonlyArray<string>, unknown>
}

export interface SystemAutomationHandler<Id extends SystemHandlerId = SystemHandlerId> {
  readonly spec: SystemAutomationSpec & { readonly handler: Id }
  readonly item?: Id extends HandlerItemOwnerId ? HandlerItemText : never
  readonly tools?: (base: Toolset, services: SystemHandlerToolServices) => Toolset
  readonly extraCapabilities?: ReadonlyArray<RunCapability>
  readonly run: (services: SystemHandlerServices) => AutomationRunner
}

export class PlanLimitPause extends Error {
  constructor(
    readonly sessionId: string,
    readonly until: number
  ) {
    super(`Paused on a plan limit until ${iso(until)}`)
  }
}

export const awaitEnded = Effect.fn("Automation.awaitEnded")(function* <
  Ended extends TerminalAutomationChatRun,
  E
>(
  observe: Effect.Effect<
    | { readonly status: typeof OBSERVED_RUN.running }
    | {
        readonly status: typeof OBSERVED_RUN.paused
        readonly sessionId: string
        readonly until: string
      }
    | Ended
    | null,
    E
  >,
  options: {
    readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "open">
    readonly runId?: string
    readonly safetyTimeoutMs?: number
  }
): Effect.fn.Return<Ended, E | PlanLimitPause> {
  const settled = yield* awaitRunState({
    sessionEvents: options.sessionEvents,
    observe,
    ...(options.runId === undefined ? {} : { runId: options.runId }),
    ...(options.safetyTimeoutMs === undefined ? {} : { safetyTimeoutMs: options.safetyTimeoutMs }),
    decide: (observed) =>
      observed !== null && observed.status === OBSERVED_RUN.running
        ? { kind: AWAIT_RUN_DECISION.wait }
        : { kind: AWAIT_RUN_DECISION.done, value: observed }
  })
  if (settled === null) throw new Error("Automation Chat run disappeared")
  if (settled.status === OBSERVED_RUN.paused) {
    return yield* Effect.fail(new PlanLimitPause(settled.sessionId, Date.parse(settled.until)))
  }
  return settled
})

export const isNoModelProvider = (cause: unknown): cause is ChatMessageError =>
  cause instanceof ChatMessageError && cause.reason === CHAT_MESSAGE_FAILURE.unavailable

interface JobRunRef {
  readonly chatRunId: string | null
  readonly chatSessionId: string | null
}

const NO_CHAT_RUN: JobRunRef = { chatRunId: null, chatSessionId: null }

const blockedOutcome = (blocked: AutomationBlockedReport): "needs_you" | "blocked" =>
  blocked.kind === AUTOMATION_BLOCKED_KIND.needs_input
    ? AUTOMATION_RUN_OUTCOME.needs_you
    : AUTOMATION_RUN_OUTCOME.blocked

export const jobResult = {
  completed: (
    outcome: "finished" | "no_change" | "needs_you" | "blocked" | "superseded",
    result: string | null,
    run: JobRunRef
  ): AutomationJobResult => ({
    status: AUTOMATION_JOB_STATUS.ended,
    outcome,
    result,
    error: null,
    ...run
  }),
  failed: (error: string | null, result: string | null, run: JobRunRef): AutomationJobResult => ({
    status: AUTOMATION_JOB_STATUS.ended,
    outcome: AUTOMATION_RUN_OUTCOME.failed,
    result,
    error,
    ...run
  }),
  blocked: (
    blocked: AutomationBlockedReport,
    result: string | null,
    run: JobRunRef
  ): AutomationJobResult => ({
    status: AUTOMATION_JOB_STATUS.ended,
    outcome: blockedOutcome(blocked),
    result,
    error: blocked.reason,
    ...run
  }),
  withoutRun: (
    outcome: "no_input" | "no_change" | "superseded",
    result: string
  ): AutomationJobResult => ({
    status: AUTOMATION_JOB_STATUS.ended,
    outcome,
    result,
    error: null,
    ...NO_CHAT_RUN
  })
}

const automationModelSelection = (
  payload: Pick<AutomationJobPayload, "model" | "contextMode">
): { readonly modelId: string } | { readonly modelRole: "background" } | Record<never, never> => {
  if (payload.contextMode === AUTOMATION_CONTEXT_MODE.fork) return {}
  if (payload.model !== null) return { modelId: payload.model }
  return { modelRole: "background" }
}

export const startAutomationRun = (
  chat: Pick<ChatMessage["Service"], "startAutomation">,
  job: AutomationJobLease,
  run: {
    readonly sessionId: string
    readonly clientId: string
    readonly prompt: string
    readonly name: string
    readonly handlerItem?: HandlerItemRef
  }
): Effect.Effect<ChatSendReceipt, ChatMessageFailure> =>
  chat.startAutomation({
    lease: { id: job.id, token: job.token },
    ...(run.handlerItem === undefined ? {} : { handlerItem: run.handlerItem }),
    sessionId: run.sessionId,
    clientId: run.clientId,
    prompt: run.prompt,
    automation: {
      automationId: job.payload.automationId,
      name: run.name,
      attemptId: job.payload.automationRunId
    },
    contextMode: job.payload.contextMode,
    ...automationModelSelection(job.payload)
  })

export const retried = Effect.fn("Automation.retried")(function* <
  Ended extends TerminalAutomationChatRun,
  E
>(
  first: Ended,
  tries: number,
  again: (tries: number) => Effect.Effect<Ended | undefined, E>
): Effect.fn.Return<Ended, E> {
  let observed = first
  for (const [step, delay] of JOB_RETRY_LADDER_MS.slice(tries - 1).entries()) {
    if (observed.status !== OBSERVED_RUN.failed || observed.wrote) break
    if (!TRANSIENT_RUN_ERROR_CODES.some((transient) => transient === observed.errorCode)) break
    yield* Effect.sleep(delay)
    const next = yield* again(tries + step + 1)
    if (next === undefined) break
    observed = next
  }
  return observed
})

export const runByRule = Effect.fn("Automation.runByRule")(function* (
  services: {
    readonly chat: Pick<ChatMessage["Service"], "startAutomation">
    readonly awaitRun: AwaitAutomationRun
  },
  job: AutomationJobLease,
  run: { readonly sessionId: string; readonly prompt: string; readonly name: string }
) {
  const clientId = `automation-run-${job.payload.automationRunId}`
  const start = Effect.fn("Automation.runByRule.start")(function* (tries: number) {
    const receipt = yield* startAutomationRun(services.chat, job, {
      ...run,
      clientId: tries === 1 ? clientId : `${clientId}-retry-${tries - 1}`
    })
    if (receipt.runId === null) throw new Error(`${run.name} has no Run identity`)
    return receipt.runId
  })
  const ended = (runId: string) =>
    services.awaitRun(runId).pipe(Effect.map((observed) => ({ ...observed, runId })))
  const first = yield* ended(job.payload.chatRun?.runId ?? (yield* start(1)))
  return yield* retried(first, 1, (tries) =>
    start(tries).pipe(
      Effect.option,
      Effect.flatMap((runId) =>
        Option.isNone(runId) ? Effect.succeed(undefined) : ended(runId.value)
      )
    )
  )
})

const occurrenceOutcome = (
  observed: TerminalAutomationChatRun,
  options: { readonly revoked: boolean; readonly handler: boolean }
): AutomationJobOutcome => {
  if (options.revoked) return "superseded"
  if (observed.status === OBSERVED_RUN.cancelled) return "cancelled"
  if (options.handler) return "failed"
  if (observed.status !== OBSERVED_RUN.completed) return observed.status
  if (observed.blocked === null) return "finished"
  return blockedOutcome(observed.blocked)
}

export const makeAutomationJobRunner = (services: {
  readonly chat: Pick<ChatMessage["Service"], "startAutomation">
  readonly queue: Pick<
    AutomationQueue["Service"],
    "prepareForkSession" | "prepareOwnChat" | "observeOccurrence"
  >
  readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "open">
  readonly executeHandler: AutomationRunner
}): ((job: AutomationJobLease) => Effect.Effect<AutomationJobSettlement, Error>) => {
  const runSession = Effect.fn("AutomationJobRunner.runSession")(function* (
    job: AutomationJobLease
  ): Effect.fn.Return<string | undefined, Error> {
    if (job.payload.contextMode === AUTOMATION_CONTEXT_MODE.fork) {
      return (yield* services.queue.prepareForkSession(job))?.sessionId
    }
    if (job.payload.chatKind === AUTOMATION_CHAT_CHOICE.yours)
      return yield* services.queue.prepareOwnChat(job)
    if (job.payload.sessionId === null) throw new Error("Automation has no Chat session")
    return job.payload.sessionId
  })
  return Effect.fn("AutomationJobRunner")(function* (
    job: AutomationJobLease
  ): Effect.fn.Return<AutomationJobSettlement, Error> {
    const checkpoint = jobHandlerItem(job.payload)
    const captured = job.payload.chatRun
    const handlerRunId = checkpoint?.runId ?? checkpoint?.previousRunId
    const bound =
      checkpoint !== undefined && handlerRunId != null
        ? {
            runId: handlerRunId,
            sessionId: checkpoint.input.sessionId,
            authority: captured?.authority ?? RUN_AUTHORITY_STATE.revoked
          }
        : captured
    if (
      job.payload.handler !== null &&
      (bound === null || bound.authority === RUN_AUTHORITY_STATE.active)
    ) {
      return yield* services.executeHandler(job)
    }
    const sessionId = bound?.sessionId ?? (yield* runSession(job))
    if (sessionId === undefined) {
      return jobResult.withoutRun("no_change", "The chat has nothing to read yet")
    }
    if (bound === null) {
      const receipt = yield* startAutomationRun(services.chat, job, {
        sessionId,
        clientId: `automation-run-${job.payload.automationRunId}`,
        prompt: job.payload.prompt,
        name: job.payload.name
      }).pipe(
        Effect.catch((cause) =>
          cause instanceof ChatMessageConflictError && cause.kind === CHAT_CONFLICT_KIND.sessionBusy
            ? Effect.map(Clock.currentTimeMillis, (now) => ({
                status: "deferred" as const,
                cause: "session_busy" as const,
                reason: cause.message,
                retryAt: now + COLLISION_RETRY_DELAY_MS,
                sessionId
              }))
            : Effect.fail(cause)
        )
      )
      if ("status" in receipt && receipt.status === AUTOMATION_JOB_STATUS.deferred) return receipt
      if (receipt.runId === null) throw new Error("Automation Chat run has no identity")
    }

    const observe = () =>
      awaitEnded(services.queue.observeOccurrence(job.payload.automationRunId), {
        sessionEvents: services.sessionEvents
      })
    const once =
      job.payload.purpose === JOB_PURPOSE.taskExecution ||
      job.payload.handler !== null ||
      bound?.authority === RUN_AUTHORITY_STATE.revoked
    const first = yield* observe()
    const observed = once
      ? first
      : yield* retried(first, 1, (tries) =>
          startAutomationRun(services.chat, job, {
            sessionId,
            clientId: `automation-run-${job.payload.automationRunId}-retry-${tries - 1}`,
            prompt: job.payload.prompt,
            name: job.payload.name
          }).pipe(
            Effect.option,
            Effect.flatMap((started) =>
              Option.isNone(started) ? Effect.succeed(undefined) : observe()
            )
          )
        )
    return {
      status: "ended",
      outcome: occurrenceOutcome(observed, {
        revoked: bound?.authority === RUN_AUTHORITY_STATE.revoked,
        handler: job.payload.handler !== null
      }),
      result: observed.result,
      error:
        observed.blocked?.reason ??
        observed.error ??
        (job.payload.handler === null
          ? null
          : "Automation authority changed before handler completion"),
      chatRunId: observed.runId,
      chatSessionId: observed.sessionId
    }
  })
}

export interface ItemLoopServices {
  readonly handlerItems: Pick<
    AutomationHandlerItems["Service"],
    "prepareHandlerItem" | "settleHandlerItem" | "giveUp"
  >
  readonly runItem: HandlerItemRunner
}

export const runItemLoop = <K extends HandlerItemKind>(
  services: ItemLoopServices,
  loop: {
    readonly label: string
    readonly kind: K
    readonly next: () => Effect.Effect<HandlerItemDataOf<K> | "idle" | "advance", Error>
    readonly commit: (data: HandlerItemDataOf<K>) => Effect.Effect<void, Error>
    readonly skip: (data: HandlerItemDataOf<K>) => Effect.Effect<string, Error>
    readonly summary: (item: HandlerItem | undefined) => string
    readonly cancelled: string
    readonly incomplete: string
  }
): AutomationRunner =>
  Effect.fn("AutomationItemLoop")(function* (
    job: AutomationJobLease
  ): Effect.fn.Return<AutomationJobResult, Error> {
    let item = jobHandlerItem(job.payload)
    const sessionId =
      item?.input.sessionId ?? job.payload.chatRun?.sessionId ?? job.payload.sessionId
    if (sessionId === null) throw new Error(`${loop.label} has no Chat session`)
    let lastRunId = item?.runId ?? item?.previousRunId ?? job.payload.chatRun?.runId ?? null
    const run = () => ({ chatRunId: lastRunId, chatSessionId: sessionId })
    const finished = (error: string | null, result = loop.summary(item)): AutomationJobResult =>
      error === null
        ? jobResult.completed("finished", result, run())
        : jobResult.failed(error, result, run())
    const failed = Effect.fn("AutomationItemLoop.failed")(function* (
      settled: HandlerItem & { readonly runId: string },
      detail: string | null
    ) {
      const data = settled.input.data
      if (!isItemKind(loop.kind, data)) return finished(detail ?? loop.incomplete)
      const told = yield* services.handlerItems.giveUp(job, settled.runId, (decision) =>
        decision.then === ITEM_GIVE_UP.streak
          ? loop
              .skip(data)
              .pipe(Effect.map((skipped) => `${loop.label} skipped ${skipped}: ${decision.reason}`))
          : Effect.succeed(
              `${loop.label} could not run: ${decision.reason} It tries the same work again on its next run.`
            )
      )
      return finished(told ?? detail ?? loop.incomplete)
    })
    while (true) {
      if (item?.phase === HANDLER_ITEM_PHASE.settled && item.blocked !== undefined)
        return jobResult.blocked(item.blocked, loop.summary(item), run())
      if (item?.phase === HANDLER_ITEM_PHASE.settled && item.failure !== null)
        return yield* failed(item, item.failure)
      if (item?.phase !== HANDLER_ITEM_PHASE.pending || item.runId === null) {
        const next = yield* loop.next()
        if (next === "idle") {
          return lastRunId === null
            ? jobResult.withoutRun("no_input", loop.summary(item))
            : jobResult.completed("finished", loop.summary(item), run())
        }
        if (next === "advance") continue
        item = yield* services.handlerItems.prepareHandlerItem(job, {
          sessionId,
          name: item?.input.name ?? job.payload.name,
          instructions: item?.input.instructions ?? job.payload.prompt,
          data: next
        })
      }
      const data = item.input.data
      if (!isItemKind(loop.kind, data))
        throw new Error(`${loop.label} received another handler's item`)
      const outcome = yield* services.runItem(job, item)
      lastRunId = outcome.item.runId
      if (outcome.state === EXECUTION_OUTCOME.cancelled)
        return finished(outcome.detail ?? loop.cancelled, outcome.result ?? loop.summary(item))
      if (outcome.state === EXECUTION_OUTCOME.blocked) {
        item = yield* services.handlerItems.settleHandlerItem(job, outcome.item)
        return jobResult.blocked(outcome.blocked, loop.summary(item), run())
      }
      if (outcome.state === EXECUTION_OUTCOME.failed) {
        item = yield* services.handlerItems.settleHandlerItem(job, outcome.item)
        return yield* failed(outcome.item, outcome.detail)
      }
      yield* loop.commit(data)
      item = yield* services.handlerItems.settleHandlerItem(job, outcome.item)
    }
  })

const renderAutomationJobPrompt = (prompt: AutomationJobPrompt): string => {
  const base =
    prompt.kind === AUTOMATION_JOB_PROMPT.text ? prompt.text : renderSpaceJobPrompt(prompt.context)
  return prompt.triggerContext === undefined ? base : `${base}\n\n${prompt.triggerContext}`
}

export const withScreenedEvents = (
  job: ClaimedAutomationJobLease,
  screened: {
    readonly triggerContext: string
    readonly itemIds: ReadonlyArray<string>
    readonly eventCount: number
    readonly rules: ReadonlyArray<string>
  }
): ClaimedAutomationJobLease => {
  const payload = {
    ...job.payload,
    prefilter: null,
    prompt: { ...job.payload.prompt, triggerContext: screened.triggerContext }
  }
  return {
    ...job,
    payload:
      payload.handler === SYSTEM_HANDLER.events || payload.handler === SYSTEM_HANDLER.checkIn
        ? {
            ...payload,
            itemIds: screened.itemIds,
            eventCount: screened.eventCount,
            rules: screened.rules
          }
        : payload
  }
}

export const renderAutomationJob = (job: ClaimedAutomationJobLease): AutomationJobLease => ({
  ...job,
  payload: { ...job.payload, prompt: renderAutomationJobPrompt(job.payload.prompt) }
})

export const triggerFeedRecord = (
  delivery: Extract<SessionLifecycleDelivery, { kind: "record" }>
): TriggerFeedRecord => {
  const event = delivery.event
  const base = {
    sequence: delivery.sequence,
    atMs: delivery.createdAtMs,
    journal: { atMs: delivery.createdAtMs, event }
  }
  if (event.type === SERVER_EVENT_TYPE.chatInputCommitted) {
    return { ...base, kind: TRIGGER_FEED_KIND.inputCommitted, sessionId: event.chat_session_id }
  }
  if (
    event.type === INTERNAL_LIFECYCLE_EVENT.runSettled &&
    event.personal &&
    event.status === RUN_SETTLED_STATUS.completed
  ) {
    return { ...base, kind: TRIGGER_FEED_KIND.runCompleted, sessionId: event.session_id }
  }
  if (
    event.type === SERVER_EVENT_TYPE.sessionActivity &&
    feedsActivityTriggers({
      sessionType: event.session.session_type,
      originAutomationId:
        event.session.origin_automation.kind === LINK.automation
          ? event.session.origin_automation.automation_id
          : null
    })
  ) {
    const lastActivity = Date.parse(event.session.last_activity)
    return {
      ...base,
      atMs: Number.isFinite(lastActivity) ? lastActivity : delivery.createdAtMs,
      kind: TRIGGER_FEED_KIND.activity,
      sessionId: event.session.session_id
    }
  }
  return { ...base, kind: TRIGGER_FEED_KIND.other, sessionId: null }
}
