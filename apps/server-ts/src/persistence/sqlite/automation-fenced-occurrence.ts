import type { SqlClient } from "effect/unstable/sql"
import type { SqlError } from "effect/unstable/sql/SqlError"
import {
  AUTOMATION_RUN_OUTCOME,
  type AutomationRunOutcome,
  ranOutcome,
  TRIGGER_STATE
} from "@arden-hq/protocol/automations"
import { Effect } from "effect"
import { OPERATIONAL_SESSION } from "@arden-hq/protocol/daemon"
import {
  type JobCompleteInput,
  type JobFailInput,
  JobLeaseLostError,
  type JobReleaseInput
} from "@arden-hq/jobs"

import type {
  AutomationRules,
  EndedAutomationRun as AutomationRunEndedEndedAutomationRun
} from "../automations/model.js"
import type { SessionLifecycleEventError } from "../sessions/events.js"
import type { UnitOfWork } from "../unit-of-work.js"
import type { WorkStoreError } from "../work/store.js"
import {
  AUTOMATION_FOLLOWUP,
  type AutomationFollowup,
  HANDLER_TOOL_NAMES
} from "../automations/queue.js"
import {
  AUTOMATION_JOB_OUTCOME,
  AUTOMATION_JOB_STATUS,
  type AutomationJobDeferral,
  type AutomationJobOutcome,
  type AutomationJobResult,
  type AutomationJobSettlement,
  type AutomationJobSkip,
  AutomationStoreError
} from "../automations/store.js"
import {
  AutomationTriggersSchema,
  makeTriggerArming,
  scheduleEffect
} from "./automation-trigger-arming.js"
import { ENDING_DETAIL, type EndingRecord } from "../runs/ending.js"
import { EXECUTION_OUTCOME } from "../runs/outcome-verdict.js"
import { JOB_SUBJECT_KIND } from "../space-job-id.js"
import { activeRunStatusList } from "./status-sets.js"
import {
  announceEnded,
  endAutomationRun,
  type EndedAutomationRun
} from "./automation-run-outcome.js"
import { announceNotice, recordAutomationEvent } from "./notices.js"
import {
  answersSchedule,
  type AutomationStoreDeps,
  type BoundAttempt,
  boundAttemptJson,
  consumeIdleInput,
  decodeBoundAttempt,
  decodeOwner,
  decodeQueueContext,
  isDefinition,
  ownerJoin,
  ownerJson,
  type QueueContext,
  type QueueEntry,
  skipEnd,
  storeError,
  type StoreOperation,
  type WorkOwner
} from "./automation-rows.js"
import { decodeJson, type JsonColumnError } from "./json.js"
import { deleteAutomationRow, haltAutomation } from "./automation-authority.js"
import { endAutoResumes, endStreak, pauseOnGivingUp } from "./automation-auto-pause.js"
import { freshRow, parseLease } from "./automation-enqueue.js"
import { hasOpenRunAsks } from "./run-cause.js"
import {
  isSpaceWorkJob,
  isUserAutomationPurpose,
  JOB_PURPOSE,
  type JobPurpose
} from "../job-classification.js"
import { iso } from "../../runtime/clock.js"
import { makeSpaceJobSql } from "./space-jobs.js"
import { quietRunOutcome, recordEnding } from "./run-ending.js"
import { readAutomationFollowup } from "./automation-followup.js"
import { recordTaskReport } from "./task-next-move.js"
import {
  type DispatchInTransaction,
  makeAutomationEventDispatch
} from "./automation-event-dispatch.js"

const raiseRunEnded = Effect.fn("AutomationSettlement.raiseRunEnded")(function* (input: {
  readonly sql: SqlClient.SqlClient
  readonly rules: AutomationRules["Service"]
  readonly dispatch: DispatchInTransaction
  readonly automationId: string
  readonly purpose: "user_automation" | "system"
  readonly attemptId: number
  readonly outcome: AutomationRunEndedEndedAutomationRun["outcome"]
  readonly text: string
  readonly sessionId: string | null
  readonly context: QueueContext
}) {
  const rows = yield* input.sql<{
    readonly name: string
    readonly automation_ref: string
    readonly public_ref: string | null
  }>`
    SELECT task.name, task.automation_ref, session.public_ref
    FROM scheduled_tasks AS task
    LEFT JOIN sessions AS session ON session.session_id = ${input.sessionId}
    WHERE task.task_id = ${input.automationId}
  `
  const row = rows[0]
  if (row === undefined) return
  const event = input.rules.runEndedEvent({
    attemptId: input.attemptId,
    automationId: input.automationId,
    automationRef: row.automation_ref,
    name: row.name,
    purpose: input.purpose,
    outcome: input.outcome,
    text: input.text,
    chat:
      input.sessionId === null || row.public_ref === null
        ? undefined
        : { sessionId: input.sessionId, publicRef: row.public_ref },
    wokenBy: input.context.trigger_context_snapshot
  })
  if (event !== undefined) yield* input.dispatch(event)
})

type SettleOperation = "complete" | "fail" | "claim"

type FencedDeps = Pick<AutomationStoreDeps, "writer" | "sessionEvents" | "rules">

interface FencedJob {
  readonly parsed: ReturnType<typeof parseLease>
  readonly queue: Pick<QueueEntry, "task_id" | "source">
  readonly pinned: { readonly chatRunId: string | null; readonly chatSessionId: string | null }
  readonly bound: BoundAttempt
  readonly owner: WorkOwner | undefined
  readonly context: QueueContext
}

export interface FencedOccurrences {
  readonly loadFenced: (
    input: { readonly id: string; readonly token: string },
    operation: StoreOperation,
    now: number
  ) => Effect.Effect<FencedJob, AutomationStoreError>
  readonly settleFenced: (
    fenced: FencedJob,
    settledAt: number,
    operation: SettleOperation,
    ending: AutomationJobResult | AutomationJobSkip
  ) => Effect.Effect<
    void,
    SqlError | AutomationStoreError | JsonColumnError | SessionLifecycleEventError | WorkStoreError,
    UnitOfWork
  >
}

export const makeFencedOccurrences = ({
  writer,
  sessionEvents,
  rules
}: FencedDeps): FencedOccurrences => {
  const sql = writer.sql
  const spaceJobs = makeSpaceJobSql(sql, sessionEvents)
  const { rearmAutomation } = makeTriggerArming({ writer, sessionEvents })
  const { dispatchInTransaction } = makeAutomationEventDispatch({ writer, sessionEvents, rules })
  const loadFenced = Effect.fn("SqliteAutomationStore.loadFenced")(function* (
    input: { readonly id: string; readonly token: string },
    operation: StoreOperation,
    now: number
  ) {
    const parsed = parseLease(input)
    const rows = yield* sql<
      Pick<QueueEntry, "task_id" | "source" | "context"> & {
        readonly owner: string | null
        readonly bound: string
        readonly chat_run_id: string | null
        readonly chat_session_id: string | null
      }
    >`
      SELECT queue.task_id, queue.source, queue.context,
             ${ownerJson(sql)} AS owner, ${boundAttemptJson(sql, "run")} AS bound,
             run.chat_run_id, run.chat_session_id
      FROM automation_event_queue AS queue
      ${ownerJoin(sql)}
      JOIN automation_runs AS run ON run.id = ${parsed.runId}
      WHERE queue.id = ${parsed.queueId} AND queue.lease_expires_at > ${iso(now)}
        AND queue.claimed_at IS NOT NULL
        AND run.task_id = queue.task_id
        AND run.status = 'running'
        AND run.claim_count = ${parsed.claimAttempt}
        AND json_extract(queue.context, '$.automation_run_id') = ${parsed.runId}
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        storeError(operation, "storage", "Could not read fenced Automation job", undefined, cause)
      )
    )
    const row = rows[0]
    if (row === undefined) throw new JobLeaseLostError(input.id)
    return {
      parsed,
      queue: { task_id: row.task_id, source: row.source },
      pinned: { chatRunId: row.chat_run_id, chatSessionId: row.chat_session_id },
      bound: yield* decodeBoundAttempt(row, operation),
      owner: yield* decodeOwner(row, operation),
      context: yield* decodeQueueContext(row, operation)
    }
  })

  const settleFenced = Effect.fn("SqliteAutomationStore.settleFenced")(function* (
    fenced: Effect.Success<ReturnType<typeof loadFenced>>,
    settledAt: number,
    operation: SettleOperation,
    ending: AutomationJobResult | AutomationJobSkip
  ) {
    const settled =
      ending.status === AUTOMATION_JOB_STATUS.ended && ending.chatRunId !== null
        ? { runId: ending.chatRunId, sessionId: ending.chatSessionId }
        : {
            runId: fenced.pinned.chatRunId,
            sessionId: fenced.pinned.chatSessionId
          }
    const settledRunId = settled.runId
    const settledSessionId = settled.sessionId
    if (operation === "complete" && settledRunId !== null) {
      const owned = yield* sql`SELECT 1 FROM chat_runs AS chat
              JOIN automation_runs AS attempt ON attempt.id = ${fenced.parsed.runId}
              WHERE chat.run_id = ${settledRunId} AND chat.session_id = ${settledSessionId}
                AND chat.status NOT IN ${activeRunStatusList}
                AND json_extract(chat.metadata_json, '$.run_context.origin') = json(attempt.origin)`
      if (owned.length !== 1)
        return yield* storeError(
          operation,
          "conflict",
          "Automation completion requires a terminal Run from this occurrence and its exact Session",
          fenced.queue.task_id
        )
    }
    const endedAt = iso(settledAt)
    const identity = {
      id: fenced.parsed.runId,
      endedAt,
      chatRunId: settledRunId,
      chatSessionId: settledSessionId
    }
    const run: EndedAutomationRun =
      ending.status === AUTOMATION_JOB_STATUS.skipped
        ? { ...identity, ...skipEnd(ending.skip), error: null, skip: ending.skip }
        : {
            ...identity,
            outcome: yield* settledOutcome(fenced.parsed.runId, ending),
            result: ending.result,
            error: ending.error,
            skip: null
          }
    const { outcome } = run
    const ran = ranOutcome(outcome)
    const { purpose } = fenced.bound
    const taskItemId = purpose === JOB_PURPOSE.taskExecution ? fenced.bound.itemId : null
    const internalSpaceJob = isSpaceWorkJob(fenced.bound)
    const definition = isDefinition(fenced.owner) ? fenced.owner : undefined
    const automation = definition?.kind === JOB_SUBJECT_KIND.automation ? definition : undefined
    const triggers =
      automation === undefined
        ? []
        : yield* decodeJson(AutomationTriggersSchema, automation.authored.triggers).pipe(
            Effect.mapError((cause) =>
              storeError(
                operation,
                "corrupt",
                "Stored Automation triggers are corrupt",
                fenced.queue.task_id,
                cause
              )
            )
          )
    const schedule =
      automation === undefined || (internalSpaceJob && triggers.length === 0)
        ? null
        : yield* scheduleEffect(rules, triggers, operation, fenced.queue.task_id)
    const wasEnabled = definition?.state.enabled === true
    let nextRunAt: string | null | undefined
    let enabled: number | undefined
    let spent = false
    if (answersSchedule(fenced.context, fenced.queue.source) && schedule !== null) {
      const oneShot = rules.oneShot(schedule)
      if (!wasEnabled || oneShot || schedule.times.length === 0) {
        nextRunAt = null
        if (oneShot) enabled = 0
        spent =
          oneShot &&
          triggers.length === schedule.times.length &&
          rules.nextRunAt(
            { times: schedule.times.filter((time) => time.kind === TRIGGER_STATE.once) },
            settledAt
          ) === null
      } else {
        const next = rules.nextRunAt(schedule, settledAt)
        nextRunAt = next === null ? null : iso(next)
      }
    }
    const followup = ran
      ? yield* readAutomationFollowup(sql, fenced.parsed.runId, settledRunId)
      : undefined
    if (followup !== undefined) {
      enabled = followup.action === AUTOMATION_FOLLOWUP.stop ? 0 : undefined
      nextRunAt = followup.action === AUTOMATION_FOLLOWUP.stop ? null : followup.at
      if (followup.action !== AUTOMATION_FOLLOWUP.stop)
        yield* sql`DELETE FROM automation_event_queue WHERE task_id = ${fenced.queue.task_id}
          AND ${freshRow(sql)} AND source = 'scheduled'`
    }
    const done = jobDone({
      purpose,
      enabled: wasEnabled,
      outcome,
      followup: followup?.action,
      spent
    })
    yield* endAutomationRun(sql, run)
    if (enabled === 0)
      yield* haltAutomation({
        sql,
        sessionEvents,
        automationId: fenced.queue.task_id,
        halt: "stop",
        settlingRunId: settledRunId ?? undefined
      })
    const counted = ending.status !== AUTOMATION_JOB_STATUS.skipped
    const lastResult = ran ? run.result : run.error
    if (definition !== undefined) {
      const { state } = definition
      yield* sql`
        UPDATE scheduled_tasks
        SET job_held_since = NULL,
            last_run_at = ${counted && ran ? endedAt : state.lastRunAt},
            last_result = ${counted ? lastResult : state.lastResult},
            next_run_at = ${nextRunAt === undefined ? state.nextRunAt : nextRunAt}
        WHERE task_id = ${definition.key}
      `
      if (counted && ran) {
        yield* endStreak(sql, definition.key)
        yield* endAutoResumes(sql, definition.key)
      }
    }
    const userAutomation = isUserAutomationPurpose(purpose)
    const endingRecord = yield* recordEnding(
      sql,
      {
        kind: "occurrence",
        purpose,
        run
      },
      sessionEvents
    )
    const told = toldOutcomeOf(endingRecord, run)
    if (
      definition !== undefined &&
      userAutomation &&
      told !== undefined &&
      settledRunId === null &&
      outcome === AUTOMATION_JOB_OUTCOME.failed
    ) {
      yield* recordAutomationEvent(sql, {
        sessionEvents,
        automationId: fenced.queue.task_id,
        attemptId: fenced.parsed.runId,
        event: "failed",
        text: told.text
      })
    }
    if (
      definition !== undefined &&
      told !== undefined &&
      (isUserAutomationPurpose(purpose) || purpose === JOB_PURPOSE.system)
    ) {
      yield* raiseRunEnded({
        sql,
        rules,
        dispatch: dispatchInTransaction,
        automationId: fenced.queue.task_id,
        purpose,
        attemptId: fenced.parsed.runId,
        outcome: told.outcome,
        text: told.text,
        sessionId: settledSessionId,
        context: fenced.context
      })
    }
    const paused =
      definition !== undefined && outcome === AUTOMATION_JOB_OUTCOME.failed && userAutomation
        ? yield* pauseOnGivingUp({
            sql,
            sessionEvents,
            automationId: fenced.queue.task_id,
            attemptId: fenced.parsed.runId,
            chatRunId: settledRunId
          })
        : false
    yield* sql`DELETE FROM automation_event_queue WHERE id = ${fenced.parsed.queueId}`
    yield* consumeIdleInput({ sql, automationId: fenced.queue.task_id, context: fenced.context })
    if (taskItemId !== null && outcome === AUTOMATION_JOB_OUTCOME.failed) {
      yield* spaceJobs.failTask(taskItemId, run.error, endedAt, settledRunId)
    }
    if (internalSpaceJob && settledRunId !== null)
      yield* recordTaskReport({ sql, sessionEvents }, settledRunId)
    if (taskItemId !== null && ran && settledRunId !== null) {
      yield* spaceJobs.keepMoving(taskItemId, settledRunId, endedAt)
    }
    if (
      schedule !== null &&
      !paused &&
      (enabled === undefined ? wasEnabled : enabled === 1) &&
      (schedule.idle !== null || schedule.count !== null)
    ) {
      yield* rearmAutomation(
        {
          automationId: fenced.queue.task_id,
          idle: schedule.idle?.idle_minutes ?? null,
          count: schedule.count?.every_n ?? null,
          chatQuiet: null
        },
        settledAt
      )
    }
    if (done && (settledRunId === null || !(yield* hasOpenRunAsks(sql, settledRunId))))
      yield* deleteAutomationRow({
        sql,
        sessionEvents,
        automationId: fenced.queue.task_id,
        settlingRunId: settledRunId ?? undefined
      })
    yield* announceEnded(sessionEvents, {
      automationId: fenced.queue.task_id,
      purpose,
      run
    })
    if (settledRunId !== null) yield* announceNotice(sql, sessionEvents, `ending:${settledRunId}`)
  })

  const settledOutcome = Effect.fn("SqliteAutomationStore.settledOutcome")(function* (
    attemptId: number,
    ending: AutomationJobResult
  ) {
    const admitted = yield* sql<{ readonly count: number; readonly quiet: number }>`
            SELECT COUNT(*) AS count, COALESCE(MIN(chat.status = 'completed' AND ${quietRunOutcome(sql, "chat")}
              AND NOT EXISTS (SELECT 1 FROM tool_calls AS made WHERE made.run_id = chat.run_id
                AND made.tool_name IN ${sql.in(HANDLER_TOOL_NAMES)} AND made.status = 'completed'
                AND COALESCE(json_extract(made.result_json, '$.is_error'), 0) = 0)), 0) AS quiet
            FROM chat_runs AS chat JOIN automation_runs AS attempt ON attempt.id = ${attemptId}
            WHERE json_extract(chat.metadata_json, '$.run_context.origin') = json(attempt.origin)`
    const ranModel = (admitted[0]?.count ?? 0) > 0
    const declared = noInput(ending.outcome, ranModel)
    return declared === AUTOMATION_JOB_OUTCOME.finished && ranModel && admitted[0]?.quiet === 1
      ? "no_change"
      : declared
  })

  return { loadFenced, settleFenced }
}

const jobDone = (input: {
  readonly purpose: JobPurpose
  readonly enabled: boolean
  readonly outcome: AutomationRunOutcome
  readonly followup: AutomationFollowup["action"] | undefined
  readonly spent: boolean
}): boolean =>
  isUserAutomationPurpose(input.purpose) &&
  input.enabled &&
  (input.outcome === AUTOMATION_JOB_OUTCOME.finished ||
    input.outcome === AUTOMATION_JOB_OUTCOME.no_change) &&
  (input.followup === AUTOMATION_FOLLOWUP.stop || (input.followup === undefined && input.spent))

const toldOutcomeOf = (record: EndingRecord | undefined, run: EndedAutomationRun) => {
  if (record === undefined)
    return run.outcome === AUTOMATION_RUN_OUTCOME.failed
      ? {
          outcome: AUTOMATION_RUN_OUTCOME.failed,
          text: run.error ?? run.result ?? "The run failed."
        }
      : undefined
  const { outcome } = record
  switch (outcome.kind) {
    case EXECUTION_OUTCOME.finished:
      return { outcome: AUTOMATION_RUN_OUTCOME.finished, text: outcome.text }
    case EXECUTION_OUTCOME.blocked:
      return {
        outcome:
          outcome.detail === ENDING_DETAIL.needsYou
            ? AUTOMATION_RUN_OUTCOME.needs_you
            : AUTOMATION_RUN_OUTCOME.finished,
        text: outcome.text
      }
    case EXECUTION_OUTCOME.waiting:
      return { outcome: AUTOMATION_RUN_OUTCOME.needs_you, text: outcome.text }
    case EXECUTION_OUTCOME.failed:
      return { outcome: AUTOMATION_RUN_OUTCOME.failed, text: outcome.text }
    case EXECUTION_OUTCOME.silent:
      return outcome.detail === ENDING_DETAIL.empty &&
        (run.outcome === AUTOMATION_RUN_OUTCOME.finished ||
          run.outcome === AUTOMATION_RUN_OUTCOME.blocked)
        ? { outcome: AUTOMATION_RUN_OUTCOME.finished, text: "" }
        : undefined
    case EXECUTION_OUTCOME.cancelled:
      return undefined
  }
}

const noInput = (outcome: AutomationJobOutcome, ranModel: boolean) => {
  if (outcome !== AUTOMATION_JOB_OUTCOME.no_input) return outcome
  return ranModel ? "finished" : "no_change"
}

const AUTOMATION_DEFERRAL_MIN_MS = 1_000

const AUTOMATION_DEFERRAL_MAX_MS = 30_000

const PLAN_LIMIT_RECHECK_MS = 15 * 60_000

const LONGEST_DEFERRAL_MS: Record<AutomationJobDeferral["cause"], number> = {
  session_busy: AUTOMATION_DEFERRAL_MAX_MS,
  no_model: AUTOMATION_DEFERRAL_MAX_MS,
  plan_limit: PLAN_LIMIT_RECHECK_MS
}

export type SettlementDeps = Pick<
  AutomationStoreDeps,
  "writer" | "sessionEvents" | "rules" | "diagnostics"
>

type SettlementFailure =
  | AutomationStoreError
  | ((WorkStoreError | SqlError | JsonColumnError | SessionLifecycleEventError) & JobLeaseLostError)

interface AutomationJobSettlementStore {
  readonly completeEffect: (
    input: JobCompleteInput<AutomationJobSettlement>
  ) => Effect.Effect<void, SettlementFailure>
  readonly failEffect: (input: JobFailInput) => Effect.Effect<void, SettlementFailure>
  readonly releaseEffect: (
    input: JobReleaseInput
  ) => Effect.Effect<void, AutomationStoreError | (SqlError & JobLeaseLostError)>
}

export const makeAutomationJobSettlement = ({
  writer,
  sessionEvents,
  rules,
  diagnostics
}: SettlementDeps): AutomationJobSettlementStore => {
  const sql = writer.sql
  const { loadFenced, settleFenced } = makeFencedOccurrences({ writer, sessionEvents, rules })
  const releaseDefinitionHold = (owner: WorkOwner | undefined) =>
    isDefinition(owner)
      ? sql`UPDATE scheduled_tasks SET job_held_since = NULL WHERE task_id = ${owner.key}`.pipe(
          Effect.asVoid
        )
      : Effect.void
  const settle = Effect.fn("SqliteAutomationStore.settle")(function* (
    input: { readonly id: string; readonly token: string },
    settledAt: number,
    operation: "complete" | "fail",
    ending: AutomationJobResult | AutomationJobSkip
  ) {
    yield* writer
      .transact(
        Effect.gen(function* () {
          const fenced = yield* loadFenced(input, operation, settledAt)
          yield* settleFenced(fenced, settledAt, operation, ending)
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError || cause instanceof JobLeaseLostError
            ? cause
            : storeError(operation, "storage", "Could not settle Automation job", undefined, cause)
        )
      )
  })

  const deferEffect = Effect.fn("SqliteAutomationStore.defer")(function* (
    input: JobCompleteInput<AutomationJobDeferral>
  ) {
    const deferred = yield* writer
      .transact(
        Effect.gen(function* () {
          const fenced = yield* loadFenced(input, "defer", input.completedAt)
          const requestedRetryAt = Number.isFinite(input.result.retryAt)
            ? input.result.retryAt
            : input.completedAt + AUTOMATION_DEFERRAL_MIN_MS
          const longest = LONGEST_DEFERRAL_MS[input.result.cause]
          const nextAttemptAt = iso(
            Math.min(
              input.completedAt + longest,
              Math.max(input.completedAt + AUTOMATION_DEFERRAL_MIN_MS, requestedRetryAt)
            )
          )
          yield* sql`
          UPDATE automation_event_queue
          SET claimed_at = NULL,
              hold_started_at = NULL,
              lease_expires_at = NULL,
              attempt_count = MAX(0, attempt_count - 1),
              last_error = NULL,
              next_attempt_at = ${nextAttemptAt}
          WHERE id = ${fenced.parsed.queueId}
        `
          yield* releaseDefinitionHold(fenced.owner)
          return {
            automationTaskId: fenced.queue.task_id,
            automationRunId: fenced.parsed.runId,
            queueId: fenced.parsed.queueId,
            nextAttemptAt
          }
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError || cause instanceof JobLeaseLostError
            ? cause
            : storeError("defer", "storage", "Could not defer Automation firing", undefined, cause)
        )
      )
    yield* diagnostics.operational({
      code: "automation.firing_deferred",
      severity: "info",
      cause: input.result.reason,
      ...deferred,
      session:
        input.result.sessionId === null
          ? { kind: OPERATIONAL_SESSION.none }
          : { kind: OPERATIONAL_SESSION.session, sessionId: input.result.sessionId }
    })
  })

  const completeEffect = (input: JobCompleteInput<AutomationJobSettlement>) => {
    const result = input.result
    switch (result.status) {
      case AUTOMATION_JOB_STATUS.deferred:
        return deferEffect({ ...input, result })
      case AUTOMATION_JOB_STATUS.skipped:
      case AUTOMATION_JOB_STATUS.ended:
        return settle(input, input.completedAt, "complete", result)
    }
  }

  const failEffect = Effect.fn("SqliteAutomationStore.fail")(function* (input: JobFailInput) {
    const retryAt = input.retryAt
    if (retryAt === null) {
      return yield* settle(input, input.failedAt, "fail", {
        status: "ended",
        outcome: "failed",
        result: null,
        error: input.error,
        chatRunId: null,
        chatSessionId: null
      })
    }
    yield* writer
      .transact(
        Effect.gen(function* () {
          const fenced = yield* loadFenced(input, "fail", input.failedAt)
          yield* sql`
          UPDATE automation_event_queue
          SET claimed_at = NULL, hold_started_at = NULL, lease_expires_at = NULL,
              last_error = ${input.error},
              next_attempt_at = ${iso(retryAt)}
          WHERE id = ${fenced.parsed.queueId}
        `
          yield* releaseDefinitionHold(fenced.owner)
          yield* sessionEvents.appendEventInTransaction({
            type: "automation_progress",
            task_id: fenced.queue.task_id,
            status: "retrying"
          })
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError || cause instanceof JobLeaseLostError
            ? cause
            : storeError("fail", "storage", "Could not retry Automation job", undefined, cause)
        )
      )
  })

  const releaseEffect = Effect.fn("SqliteAutomationStore.release")(function* (
    input: JobReleaseInput
  ) {
    yield* writer
      .transact(
        Effect.gen(function* () {
          const fenced = yield* loadFenced(input, "release", input.releasedAt)
          yield* sql`
        UPDATE automation_event_queue
        SET claimed_at = NULL, hold_started_at = NULL, lease_expires_at = NULL
        WHERE id = ${fenced.parsed.queueId}
      `
          yield* releaseDefinitionHold(fenced.owner)
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError || cause instanceof JobLeaseLostError
            ? cause
            : storeError("release", "storage", "Could not release Automation job", undefined, cause)
        )
      )
  })

  return { completeEffect, failEffect, releaseEffect }
}
