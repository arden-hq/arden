import { inArdenWords } from "../restart-notice.js"
import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient } from "effect/unstable/sql"
import type { Statement } from "effect/unstable/sql/Statement"
import {
  AUTOMATION_CHAT_CHOICE,
  AUTOMATION_CONTEXT_MODE,
  type AutomationContextMode
} from "@arden-hq/protocol/automations"
import { CHAT_RUN_ERROR_CODE, isLastingRunError, providerSentence } from "@arden-hq/protocol/chat"
import { DateTime, Effect, Schema } from "effect"
import { cutText, firstLine } from "@arden-hq/std/text"
import { sha256Hex } from "@arden-hq/std/hash"

import type { AutomationJobHandler, AutomationJobPayload } from "../automations/store.js"
import type { MutationOperationIdentity } from "../tools/mutation-receipt.js"
import type { RunAuthorityState } from "./run-context.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { JOB_SUBJECT_KIND } from "../space-job-id.js"
import { captureMutationVersions } from "./mutation-links.js"
import {
  classificationOf,
  eventBatchOf,
  type QueueContext,
  storeError,
  type StoreOperation,
  type WorkOwner
} from "./automation-rows.js"
import { eventBatchCount, eventItemIds } from "../automations/event-batch.js"
import { eventRulesOf } from "./automation-event-batch.js"
import { haltAutomation } from "./automation-authority.js"
import { internalRef } from "./space-row.js"
import { isUserAutomationPurpose, type JobClassification } from "../job-classification.js"
import { iso } from "../../runtime/clock.js"
import { listenerTriggers, restartMeasuredTriggers } from "./automation-trigger-arming.js"
import { recordAutomationEvent } from "./notices.js"
import {
  type AutomationRules,
  SYSTEM_HANDLER,
  SystemHandlerIdSchema
} from "../automations/model.js"
import { userAutomationSql } from "./authority-sql.js"

const JobChatRunSchema = Schema.NullOr(
  Schema.Struct({
    runId: Schema.NonEmptyString,
    sessionId: Schema.NonEmptyString,
    authority: Schema.Literals(["active", "settling", "revoked"])
  })
)

export const readJobChatRun = Effect.fn("AutomationJob.readChatRun")(function* (
  row:
    | {
        readonly chat_run_id: string | null
        readonly chat_session_id: string | null
        readonly authority: RunAuthorityState | null
      }
    | undefined,
  operation: StoreOperation,
  automationId: string
) {
  if (!row)
    return yield* storeError(
      operation,
      "corrupt",
      "The Automation occurrence is missing",
      automationId
    )
  return yield* Schema.decodeUnknownEffect(JobChatRunSchema)(
    row.chat_run_id === null
      ? null
      : { runId: row.chat_run_id, sessionId: row.chat_session_id, authority: row.authority }
  ).pipe(
    Effect.mapError((cause) =>
      storeError(
        operation,
        "corrupt",
        "The Automation Run identity is incomplete",
        automationId,
        cause
      )
    )
  )
})

const JobHandlerIdSchema = Schema.NullOr(SystemHandlerIdSchema)

export const isJobHandlerId = Schema.is(JobHandlerIdSchema)

export const unknownHandlerMessage = (handler: string | null): string =>
  `Unknown Automation handler: ${handler}`

export const readJobHandler = Effect.fn("AutomationJob.readHandler")(function* (
  handler: string | null,
  context: QueueContext,
  operation: StoreOperation,
  automationId: string
) {
  if (!isJobHandlerId(handler))
    return yield* storeError(operation, "corrupt", unknownHandlerMessage(handler), automationId)
  return jobHandler(handler, context)
})

export const jobHandler = (
  id: typeof JobHandlerIdSchema.Type,
  context: QueueContext
): AutomationJobHandler => {
  switch (id) {
    case null:
      return { handler: id }
    case SYSTEM_HANDLER.memoryCapture:
    case SYSTEM_HANDLER.dailySummary:
    case SYSTEM_HANDLER.wikiMaintenance:
    case SYSTEM_HANDLER.memoryDream:
      return context.handler_item === undefined
        ? { handler: id }
        : { handler: id, handlerItem: context.handler_item }
    case SYSTEM_HANDLER.chatSummaries:
    case SYSTEM_HANDLER.postPrep:
      return { handler: id }
    case SYSTEM_HANDLER.events:
    case SYSTEM_HANDLER.checkIn: {
      const batch = eventBatchOf(context)
      return {
        handler: id,
        itemIds: eventItemIds(batch),
        eventCount: eventBatchCount(batch),
        rules: eventRulesOf(context)
      }
    }
  }
}

interface ClaimedWork {
  readonly job: JobClassification
  readonly name: string
  readonly model: string | null
  readonly chatKind: "own" | "yours"
  readonly chatId: string | null
  readonly handler: string | null
  readonly ref: string
  readonly contextMode: AutomationContextMode
  readonly cooldownMinutes: number | null
  readonly instructionRevisionId: number | null
  readonly heldSince: string | null
  readonly jobOwner: Pick<AutomationJobPayload, "automationId" | "taskItemId">
}

const workOf = (owner: WorkOwner) => {
  switch (owner.kind) {
    case JOB_SUBJECT_KIND.task:
      return {
        job: classificationOf(owner),
        name: owner.text,
        model: null,
        chatKind: "own" as const,
        chatId: owner.chatId,
        handler: null,
        ref: internalRef(owner.key),
        contextMode: "fresh" as const,
        cooldownMinutes: null,
        instructionRevisionId: null,
        heldSince: null
      }
    case JOB_SUBJECT_KIND.automation: {
      const { authored } = owner
      const chatKind =
        isUserAutomationPurpose(owner.purpose) && authored.chatOrigin !== owner.key
          ? ("yours" as const)
          : ("own" as const)
      return {
        job: classificationOf(owner),
        name: authored.name,
        model: authored.model,
        chatKind,
        chatId: authored.chatId,
        handler: authored.handler,
        ref: authored.ref,
        contextMode:
          chatKind === AUTOMATION_CHAT_CHOICE.yours &&
          authored.contextMode === AUTOMATION_CONTEXT_MODE.continue
            ? ("fork" as const)
            : authored.contextMode,
        cooldownMinutes: authored.cooldownMinutes,
        instructionRevisionId: authored.instructionRevisionId,
        heldSince: owner.state.heldSince
      }
    }
  }
}

export const claimedWork = (owner: WorkOwner): ClaimedWork => ({
  ...workOf(owner),
  jobOwner: { automationId: owner.key, taskItemId: "itemId" in owner ? owner.itemId : null }
})

const FAILURES_BEFORE_GIVING_UP = 3

const AUTO_RESUME_WAIT_HOURS = [1, 6, 24, 72] as const

export type GiveUpCause =
  | { readonly kind: "streak" }
  | {
      readonly kind: "lasting"
      readonly said: string
      readonly next: string
      readonly canEndWithoutOwner: boolean
    }

export const ITEM_GIVE_UP = { lasting: "keep", streak: "skip" } as const satisfies Record<
  GiveUpCause["kind"],
  string
>

export type ItemGiveUp = (typeof ITEM_GIVE_UP)[keyof typeof ITEM_GIVE_UP]

export const givesUp = Effect.fn("AutomationGiveUp.givesUp")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly automationId: string
    readonly attemptId: number
    readonly chatRunId: string | null
    readonly item: string | null
  }
) {
  const { automationId, attemptId, item } = input
  const lasting = yield* sql<{ readonly error_code: string | null; readonly error: string | null }>`
    SELECT chat.error_code, COALESCE(chat.error_message, attempt.error) AS error
    FROM chat_runs AS chat JOIN automation_runs AS attempt ON attempt.id = ${attemptId}
    WHERE chat.run_id = ${input.chatRunId}`
  const refused = lasting[0]
  if (refused !== undefined && isLastingRunError(refused.error_code)) {
    const error = inArdenWords(refused.error ?? "").trim()
    return {
      kind: "lasting" as const,
      said: providerSentence(error) ?? (cutText(firstLine(error), 200) || "Its run failed."),
      next:
        refused.error_code === CHAT_RUN_ERROR_CODE.modelUnavailable
          ? "Pick another model for it, then resume it."
          : "Resume it once that's fixed.",
      canEndWithoutOwner: refused.error_code !== CHAT_RUN_ERROR_CODE.requestInvalid
    }
  }
  const streak = yield* sql<{ readonly failed_runs: number }>`UPDATE scheduled_tasks
    SET failed_runs = CASE WHEN failed_attempt IS ${attemptId} THEN failed_runs
        WHEN failed_item IS ${item} THEN failed_runs + 1 ELSE 1 END,
      failed_item = ${item}, failed_attempt = ${attemptId}
    WHERE task_id = ${automationId} RETURNING failed_runs`
  return (streak[0]?.failed_runs ?? 0) >= FAILURES_BEFORE_GIVING_UP
    ? { kind: "streak" as const }
    : undefined
})

export const endStreak = (sql: SqlClient.SqlClient, automationId: string): Statement<Row> =>
  sql`UPDATE scheduled_tasks SET failed_runs = 0, failed_item = NULL WHERE task_id = ${automationId}`

export const endAutoResumes = (sql: SqlClient.SqlClient, automationId: string): Statement<Row> =>
  sql`UPDATE scheduled_tasks SET auto_resumes = 0
    WHERE task_id = ${automationId} AND auto_resumes != 0`

const bookAutoResume = Effect.fn("AutomationGiveUp.bookAutoResume")(function* (
  sql: SqlClient.SqlClient,
  automationId: string
) {
  const rows = yield* sql<{ readonly auto_resumes: number }>`
    SELECT auto_resumes FROM scheduled_tasks WHERE task_id = ${automationId}`
  const hours = AUTO_RESUME_WAIT_HOURS[rows[0]?.auto_resumes ?? 0]
  if (hours === undefined) return false
  const at = DateTime.formatIso(DateTime.add(yield* DateTime.now, { hours }))
  yield* sql`UPDATE scheduled_tasks SET auto_resume_at = ${at} WHERE task_id = ${automationId}`
  return true
})

export const giveUpReason = (cause: GiveUpCause): string =>
  cause.kind === "lasting" ? cause.said : `it failed ${FAILURES_BEFORE_GIVING_UP} runs in a row`

export const pauseOnGivingUp = Effect.fn("AutomationGiveUp.pause")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly automationId: string
  readonly attemptId: number
  readonly chatRunId: string | null
}) {
  const { sql, automationId } = options
  const cause = yield* givesUp(sql, { ...options, item: null })
  if (cause === undefined) return false
  const live = yield* sql`SELECT task_id FROM scheduled_tasks
    WHERE task_id = ${automationId} AND ${userAutomationSql()} AND enabled = 1`
  if (live.length === 0) return false
  yield* endStreak(sql, automationId)
  yield* haltAutomation({
    sql,
    sessionEvents: options.sessionEvents,
    automationId,
    halt: "pause"
  })
  const triesAgain =
    cause.kind === "lasting" && cause.canEndWithoutOwner
      ? yield* bookAutoResume(sql, automationId)
      : false
  yield* recordAutomationEvent(sql, {
    sessionEvents: options.sessionEvents,
    automationId,
    attemptId: options.attemptId,
    event: "paused",
    text:
      cause.kind === "streak"
        ? `Paused after ${FAILURES_BEFORE_GIVING_UP} failed runs in a row. Resume it once the cause is fixed.`
        : `Paused: ${cause.said} ${triesAgain ? "Arden will try it again by itself. " : ""}${cause.next}`
  })
  return true
})

export const SPACE_ARCHIVED_PAUSE_LINE = "Paused: its chat's Space was archived"

interface SpacePausePayload {
  readonly kind: "automation_space_paused"
  readonly spaceId: string
  readonly resumedAt: string | null
}

export const pauseForArchivedSpace = Effect.fn("AutomationAutoPause.pauseForArchivedSpace")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly sessionEvents: SessionLifecycleEvents["Service"]
    readonly spaceId: string
    readonly mutation?: MutationOperationIdentity | undefined
  }) {
    const { sql } = options
    const paused = yield* sql<{ readonly task_id: string }>`
      SELECT task_id FROM scheduled_tasks
      WHERE ${userAutomationSql()} AND enabled = 1
        AND thread_id IN (SELECT session_id FROM sessions WHERE space_id = ${options.spaceId})`
    const at = DateTime.formatIso(yield* DateTime.now)
    for (const { task_id: automationId } of paused) {
      const recordVersions = yield* captureMutationVersions(sql, {
        domain: "automation",
        id: automationId,
        identity: options.mutation
      })
      yield* haltAutomation({
        sql,
        sessionEvents: options.sessionEvents,
        automationId,
        halt: "stop"
      })
      const payload: SpacePausePayload = {
        kind: "automation_space_paused",
        spaceId: options.spaceId,
        resumedAt: null
      }
      yield* sql`INSERT INTO automation_deliveries (
          delivery_id, task_id, delivered_at, subject, body, payload, status, created_at, destinations
        ) VALUES (
          ${sha256Hex(`automation-space-paused:${automationId}:${at}`)}, ${automationId}, ${at},
          'paused', ${SPACE_ARCHIVED_PAUSE_LINE}, ${JSON.stringify(payload)}, 'delivered', ${at}, '[]'
        ) ON CONFLICT(delivery_id) DO NOTHING`
      yield* recordVersions
    }
    return paused.map((row) => row.task_id)
  }
)

const endAutoPause = Effect.fn("AutomationAutoPause.end")(function* (
  sql: SqlClient.SqlClient,
  automationId: string
) {
  const at = DateTime.formatIso(yield* DateTime.now)
  yield* endStreak(sql, automationId)
  yield* sql`UPDATE automation_deliveries SET payload = json_set(payload, '$.resumedAt', ${at})
    WHERE task_id = ${automationId}
      AND json_extract(payload, '$.kind') IN ('automation_paused', 'automation_space_paused')
      AND json_extract(payload, '$.resumedAt') IS NULL`
})

export const resumeAutomation = Effect.fn("AutomationResume.resume")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly automationId: string
  readonly nextRunAt: string | null
}) {
  const { sql, automationId } = options
  yield* sql`UPDATE scheduled_tasks
    SET enabled = 1, paused_at = NULL, next_run_at = ${options.nextRunAt},
      auto_resume_at = NULL, auto_resumes = 0
    WHERE task_id = ${automationId}`
  yield* endAutoPause(sql, automationId)
  yield* restartMeasuredTriggers(sql, automationId)
  yield* restartAutomationPositions(sql, automationId)
})

export const automationPositionNamespace = (automationId: string): string => automationId

const restartAutomationPositions = (sql: SqlClient.SqlClient, automationId: string) =>
  sql`DELETE FROM monitor_state WHERE namespace = ${automationPositionNamespace(automationId)}`

export const resumeDueAutomations = Effect.fn("AutomationResume.resumeDue")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly rules: AutomationRules["Service"]
  readonly now: string
}) {
  const { sql, rules, now } = options
  const due = yield* sql<{
    readonly task_id: string
    readonly triggers: string
    readonly auto_resumes: number
  }>`
    SELECT task.task_id, task.triggers, task.auto_resumes
    FROM scheduled_tasks AS task
    WHERE ${userAutomationSql("task")} AND task.enabled = 0
      AND task.auto_resume_at IS NOT NULL AND task.auto_resume_at <= ${now}
      AND NOT EXISTS (
        SELECT 1 FROM sessions AS chat JOIN spaces AS space ON space.space_id = chat.space_id
        WHERE chat.session_id = task.thread_id AND space.archived_at IS NOT NULL
      )
    ORDER BY task.auto_resume_at, task.task_id`
  for (const row of due) {
    yield* resumeOnTriggers({ sql, rules, row, now })
    yield* sql`UPDATE scheduled_tasks SET auto_resumes = ${row.auto_resumes + 1}
      WHERE task_id = ${row.task_id}`
  }
})

export const resumeOnTriggers = Effect.fn("AutomationResume.resumeOnTriggers")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly rules: AutomationRules["Service"]
  readonly row: { readonly task_id: string; readonly triggers: string }
  readonly now: string
}) {
  const { rules, row, now } = options
  const triggers = yield* listenerTriggers(row)
  const next =
    triggers === undefined
      ? null
      : yield* Effect.try(() => rules.nextRunAt(rules.triggers(triggers), Date.parse(now))).pipe(
          Effect.orElseSucceed(() => null)
        )
  yield* resumeAutomation({
    sql: options.sql,
    automationId: row.task_id,
    nextRunAt: next === null ? null : iso(next)
  })
})
