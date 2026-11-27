import type { SqlClient, SqlError } from "effect/unstable/sql"
import {
  AUTOMATION_CONTEXT_MODE,
  AUTOMATION_OCCURRENCE,
  type AutomationContextMode
} from "@arden-hq/protocol/automations"
import { AutomationTriggerContextSchema } from "@arden-hq/protocol/effect/automations"
import { Clock, Effect } from "effect"
import { RUN_ORIGIN } from "@arden-hq/protocol/runs"
import { cutText } from "@arden-hq/std/text"
import {
  type JobClaimInput,
  type JobCompleteInput,
  type JobFailInput,
  JobLeaseLostError,
  type JobReleaseInput,
  type JobRenewInput
} from "@arden-hq/jobs"

import type { Writer } from "./deps.js"
import { AUTOMATION_JOB_PROMPT, type AutomationJobPrompt } from "../automations/job-prompt.js"
import { AutomationQueue } from "../automations/queue.js"
import { JOB_SUBJECT_KIND } from "../space-job-id.js"
import { activeRunStatusList } from "./status-sets.js"
import {
  batchAtClaim,
  heldBehindProducer,
  jobPrefilter,
  withEventText
} from "./automation-event-batch.js"
import {
  boundAttemptJson,
  decodeOwnedAttempt,
  decodeOwner,
  decodeQueueContext,
  encodeQueueContext,
  hasOwner,
  jobHeldSince,
  ownerJoin,
  ownerJson,
  type QueueClaim,
  queueColumns,
  type QueueEntry,
  skipRan,
  storeError,
  triggerContextForClaim,
  type WorkOwner
} from "./automation-rows.js"
import {
  captureRunTask,
  queueOccurrenceId,
  runAuthorityState,
  type RunAuthorityState,
  scheduledRunOrigin
} from "./run-context.js"
import { causingAutomation } from "./run-cause.js"
import {
  claimedWork,
  isJobHandlerId,
  jobHandler,
  readJobChatRun,
  readJobHandler,
  resumeDueAutomations,
  unknownHandlerMessage
} from "./automation-auto-pause.js"
import { dropClosedAsks } from "./automation-trigger-feed.js"
import { encodeJson } from "./json.js"
import { enqueue, holdForCooldown, parseLease, type QueueWriter } from "./automation-enqueue.js"
import { iso } from "../../runtime/clock.js"
import {
  makeAutomationJobSettlement,
  makeFencedOccurrences,
  type SettlementDeps
} from "./automation-fenced-occurrence.js"
import { makeOwnerChats } from "./owner-update.js"
import { makeSpaceJobSql, readTaskWorkerContext } from "./space-jobs.js"
import { pendingDecisionCards } from "./run-question-read.js"
import { taskStandsSql } from "./work-records.js"
import { taskUnfinishedSql } from "./task-status-sql.js"
import {
  type AddedTaskHistory,
  hasPendingTaskApproval,
  hasPendingTaskQuestion,
  journalTaskHistory
} from "./task-next-move.js"
import {
  type AutomationJobSettlement,
  AutomationStoreError,
  type ClaimedAutomationJobLease
} from "../automations/store.js"
import { wakeChainDepth } from "../automations/chain-depth.js"

type ClaimedPrompt = (
  owner: WorkOwner,
  contextMode: AutomationContextMode,
  triggerContext: string | undefined
) => Effect.Effect<AutomationJobPrompt, AutomationStoreError | SqlError.SqlError>

const makeClaimedPrompt = (sql: SqlClient.SqlClient): ClaimedPrompt => {
  const authoredPrompt = Effect.fn("SqliteAutomationStore.authoredPrompt")(function* (
    owner: Extract<WorkOwner, { readonly kind: "automation" }>,
    contextMode: AutomationContextMode,
    triggerContext: string | undefined
  ) {
    const text = owner.authored.prompt
    if (contextMode !== AUTOMATION_CONTEXT_MODE.fresh)
      return {
        kind: AUTOMATION_JOB_PROMPT.text,
        text,
        triggerContext
      } satisfies AutomationJobPrompt
    const cards = yield* sql<{
      readonly count: number
      readonly run_id: string
      readonly tool_call_id: string
      readonly tool_name: string
      readonly preview: string | null
      readonly arguments_json: string
    }>`
      SELECT COUNT(*) OVER () AS count, card.run_id, card.tool_call_id,
        card.tool_name, card.preview, call.arguments_json
      FROM (${pendingDecisionCards(sql)}) AS card
      JOIN chat_runs AS run ON run.run_id = card.run_id
      JOIN tool_calls AS call ON call.run_id = card.run_id
        AND call.tool_call_id = card.tool_call_id
      WHERE ${causingAutomation(sql, "run")} = ${owner.key}
      ORDER BY card.requested_at, card.run_id, card.tool_call_id
      LIMIT 32
    `
    const pendingContext =
      cards.length === 0
        ? ""
        : `\n\nExisting requests waiting for the user's decision (${cards[0]?.count ?? cards.length} total). These cards are context, not permission. Refer to an existing card by its exact run and call IDs; do not repeat its pending action.\n${cards
            .map(
              (card) =>
                `- run ${card.run_id}, call ${card.tool_call_id}, tool ${card.tool_name}, preview ${JSON.stringify(card.preview)}, arguments ${cutText(card.arguments_json, 2_048, { suffix: " [arguments truncated]" })}`
            )
            .join(
              "\n"
            )}${cards[0] !== undefined && cards[0].count > cards.length ? "\nMore pending cards remain unresolved." : ""}`
    return {
      kind: AUTOMATION_JOB_PROMPT.text,
      text: `${text}${pendingContext}`,
      triggerContext
    } satisfies AutomationJobPrompt
  })

  return Effect.fn("SqliteAutomationStore.claimedPrompt")(function* (
    owner: WorkOwner,
    contextMode: AutomationContextMode,
    triggerContext: string | undefined
  ) {
    switch (owner.kind) {
      case JOB_SUBJECT_KIND.task:
        return {
          kind: AUTOMATION_JOB_PROMPT.spaceJob,
          context: {
            kind: "task_execution",
            task: yield* readTaskWorkerContext(sql, owner.itemId)
          },
          triggerContext
        } satisfies AutomationJobPrompt
      case JOB_SUBJECT_KIND.automation:
        return yield* authoredPrompt(owner, contextMode, triggerContext)
    }
  })
}

const reopenDeferredTasks = Effect.fn(function* ({ sql, sessionEvents }: QueueWriter, now: string) {
  const rows = yield* sql<{
    readonly item_id: string
    readonly space_id: string | null
    readonly text: string
  }>`
    UPDATE space_tasks SET status = 'open', next_attempt_at = NULL, updated_at = ${now}
    WHERE item_id IN (SELECT item.item_id FROM space_tasks AS item
      LEFT JOIN spaces AS space ON space.space_id = item.space_id
      WHERE item.status = 'deferred'
        AND (item.space_id IS NULL OR space.archived_at IS NULL)
        AND item.next_attempt_at IS NOT NULL AND item.next_attempt_at <= ${now}
      ORDER BY item.next_attempt_at, item.item_id LIMIT 100)
    RETURNING item_id, space_id, text
  `
  for (const row of rows) {
    yield* journalTaskHistory(
      sql,
      sessionEvents,
      yield* sql<AddedTaskHistory>`INSERT INTO space_task_events (space_id, item_id, event_type, summary, created_at)
        VALUES (${row.space_id}, ${row.item_id}, 'reopened', ${row.text}, ${now})
        RETURNING event_id, item_id, run_ref`
    )
  }
  return rows
})

const nextLeaseStamp = (epochMs: number, previous: string | null): string => {
  const previousMs = previous === null ? Number.NEGATIVE_INFINITY : Date.parse(previous)
  return iso(Math.max(epochMs, Number.isFinite(previousMs) ? previousMs + 1 : epochMs))
}

const makeAutomationJobClaim = ({
  writer,
  sessionEvents,
  rules,
  loadFenced,
  settleFenced
}: Pick<SettlementDeps, "writer" | "sessionEvents" | "rules"> & {
  readonly loadFenced: ReturnType<typeof makeFencedOccurrences>["loadFenced"]
  readonly settleFenced: ReturnType<typeof makeFencedOccurrences>["settleFenced"]
}) => {
  const sql = writer.sql
  const spaceJobs = makeSpaceJobSql(sql, sessionEvents)
  const claimedPrompt = makeClaimedPrompt(sql)

  const { openChat, isLiveChat } = makeOwnerChats(sql, sessionEvents)

  const materializeDue = Effect.fn("SqliteAutomationStore.materializeDue")(function* (now: string) {
    const due = yield* sql<{ readonly task_id: string; readonly next_run_at: string }>`
      SELECT task_id, next_run_at
      FROM scheduled_tasks AS task
      WHERE purpose IN ('user_automation', 'system') AND enabled = 1
        AND next_run_at IS NOT NULL
        AND next_run_at <= ${now}
        AND ${jobHeldSince(sql, "task")} IS NULL
        AND NOT EXISTS (
          SELECT 1 FROM automation_event_queue AS queued
          WHERE queued.task_id = task.task_id
            AND queued.source = 'scheduled'
            AND queued.event_key = task.next_run_at
        )
      ORDER BY next_run_at, task_id
      LIMIT 100
    `
    for (const task of due)
      yield* enqueue(
        { sql, sessionEvents },
        {
          automationId: task.task_id,
          source: "scheduled",
          key: task.next_run_at,
          pending: "add",
          context: { scheduled_for: task.next_run_at, automation_run_id: null }
        }
      )
  })

  const claimEffect = Effect.fn("SqliteAutomationStore.claim")(function* (input: JobClaimInput) {
    const nowText = iso(input.now)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          for (const task of yield* reopenDeferredTasks({ sql, sessionEvents }, nowText))
            yield* spaceJobs.queueTaskWake(task.item_id, nowText, { kind: "continuation" })
          yield* resumeDueAutomations({ sql, rules, now: nowText })
          yield* materializeDue(nowText)
          yield* spaceJobs.materializeDue(nowText)
          yield* dropClosedAsks(sql, nowText)
          const leases: Array<ClaimedAutomationJobLease> = []
          while (leases.length < input.limit) {
            const candidates = yield* sql<
              QueueEntry &
                QueueClaim & {
                  readonly owner: string | null
                  readonly admitted_run_id: number | null
                  readonly admitted_session_id: string | null
                  readonly bound: string | null
                }
            >`
            SELECT ${queueColumns(sql)}, ${ownerJson(sql)} AS owner,
                   admitted.id AS admitted_run_id, admitted.chat_session_id AS admitted_session_id,
                   CASE WHEN admitted.id IS NOT NULL THEN ${boundAttemptJson(sql, "admitted")} END
                     AS bound
            FROM automation_event_queue AS queue
            ${ownerJoin(sql)}
            LEFT JOIN sessions AS run_chat ON run_chat.session_id = task.thread_id
            LEFT JOIN automation_runs AS admitted
              ON admitted.id = json_extract(queue.context, '$.automation_run_id')
                AND admitted.task_id = queue.task_id
            WHERE ${hasOwner(sql)}
              AND (queue.next_attempt_at IS NULL OR queue.next_attempt_at <= ${nowText})
              AND (item.item_id IS NULL OR admitted.chat_run_id IS NOT NULL
                OR json_extract(queue.context, '$.person_change_at') IS NOT NULL
                OR item.next_attempt_at IS NULL OR item.next_attempt_at <= ${nowText})
              -- A Task moved to the background during its step in a chat goes on
              -- from where that step ends, not beside it.
              AND (item.item_id IS NULL OR admitted.chat_run_id IS NOT NULL
                OR NOT EXISTS (SELECT 1 FROM chat_runs AS step
                  WHERE json_extract(step.metadata_json, '$.run_context.task.item_id') = item.item_id
                    AND json_extract(step.metadata_json, '$.run_context.origin.kind') = 'chat'
                    AND json_extract(step.metadata_json, '$.run_context.origin.session_id') =
                      item.home_session_id
                    AND step.status IN ${activeRunStatusList}))
              AND NOT ${heldBehindProducer(sql, "queue")}
              AND (item.item_id IS NULL OR NOT ${hasPendingTaskQuestion(sql, sql`item.item_id`)}
                OR admitted.chat_run_id IS NOT NULL
                OR (json_extract(queue.context, '$.person_change_at') IS NOT NULL
                  AND NOT ${hasPendingTaskApproval(sql, sql`item.item_id`)}))
              AND CASE WHEN task.task_id IS NOT NULL THEN
                (queue.claimed_at IS NULL AND ${jobHeldSince(sql, "task")} IS NULL)
                OR
                (queue.claimed_at IS NOT NULL AND queue.lease_expires_at <= ${nowText}
                  AND ${jobHeldSince(sql, "task")} IS NOT NULL)
              ELSE
                (queue.claimed_at IS NULL AND NOT EXISTS (
                  SELECT 1 FROM automation_event_queue AS working
                  WHERE working.task_id = queue.task_id AND working.claimed_at IS NOT NULL))
                OR
                (queue.claimed_at IS NOT NULL AND queue.lease_expires_at <= ${nowText})
              END
              AND (CASE WHEN task.task_id IS NOT NULL THEN task.enabled = 1
                  ELSE ${taskStandsSql(sql, "item")} END
                OR admitted.chat_run_id IS NOT NULL)
              -- A user's Automation waits for its own chat to be free. A run that
              -- reads one of your chats works in a copy of it, so nothing waits.
              AND (
                task.purpose IS NOT 'user_automation'
                OR admitted.chat_run_id IS NOT NULL
                OR (run_chat.origin_automation_id IS NOT task.task_id AND task.context_mode = 'continue')
                OR NOT EXISTS (
                  SELECT 1
                  FROM chat_runs AS active_run
                  JOIN sessions AS own ON own.session_id = active_run.session_id
                  WHERE own.origin_automation_id = task.task_id AND own.session_type = 'channel'
                    AND active_run.status IN ${activeRunStatusList}
                )
              )
            ORDER BY queue.created_at, queue.id
            LIMIT 1
          `
            const candidate = candidates[0]
            if (candidate === undefined) break
            if (
              candidate.admitted_run_id === null &&
              (yield* holdForCooldown(sql, candidate, input.now))
            )
              continue
            const owner = yield* decodeOwner(candidate, "claim")
            if (owner === undefined) {
              return yield* storeError(
                "claim",
                "corrupt",
                "Automation job has no owner",
                candidate.task_id
              )
            }
            const bound =
              candidate.bound === null
                ? undefined
                : yield* decodeOwnedAttempt(
                    { task_id: candidate.task_id, bound: candidate.bound },
                    owner,
                    "claim"
                  )
            const work = claimedWork(owner)
            let sessionId: string | null
            switch (owner.kind) {
              case JOB_SUBJECT_KIND.task:
                sessionId =
                  candidate.admitted_session_id ??
                  owner.chatId ??
                  (yield* openChat({
                    owner,
                    name: owner.text,
                    spaceId: owner.spaceId,
                    model: null,
                    now: nowText
                  }))
                break
              case JOB_SUBJECT_KIND.automation:
                if (work.chatId === null && work.handler === null) {
                  return yield* storeError(
                    "claim",
                    "corrupt",
                    "Automation has no Chat session",
                    candidate.task_id
                  )
                }
                sessionId =
                  work.chatId === null || (yield* isLiveChat(work.chatId))
                    ? work.chatId
                    : yield* openChat({
                        owner,
                        name: work.name,
                        spaceId: work.job.owner_space_id,
                        model: work.model,
                        now: nowText
                      })
                break
            }
            let context = yield* decodeQueueContext(candidate, "claim")
            if (context.automation_run_id === null) {
              context = yield* batchAtClaim({
                sql,
                row: {
                  id: candidate.id,
                  task_id: candidate.task_id,
                  purpose: work.job.purpose,
                  handler: work.handler,
                  source: candidate.source,
                  attempt_count: candidate.attempt_count,
                  cooldown_minutes: work.cooldownMinutes,
                  created_at: candidate.created_at
                },
                context,
                now: nowText
              })
              if (
                candidate.source === AUTOMATION_OCCURRENCE.event ||
                candidate.source === AUTOMATION_OCCURRENCE.manual
              )
                context = withEventText(context, input.now, work.cooldownMinutes)
            }
            const stamp = nextLeaseStamp(input.now, candidate.claimed_at)
            const startedAt = work.heldSince ?? nowText
            const rowHoldStart = candidate.claimed_at === null ? nowText : candidate.hold_started_at
            yield* sql`
            UPDATE automation_event_queue
            SET claimed_at = ${stamp}, lease_expires_at = ${iso(Date.parse(stamp) + input.leaseDurationMs)}, attempt_count = attempt_count + 1,
                hold_started_at = ${owner.kind === JOB_SUBJECT_KIND.automation ? null : rowHoldStart},
                last_error = NULL
            WHERE id = ${candidate.id}
              AND claimed_at IS ${candidate.claimed_at}
          `
            if (owner.kind === JOB_SUBJECT_KIND.automation)
              yield* sql`
              UPDATE scheduled_tasks
              SET job_held_since = ${startedAt}
              WHERE task_id = ${owner.key}
            `
            let automationRunId = context.automation_run_id
            if (automationRunId === null) {
              const trigger = triggerContextForClaim({
                context,
                source: candidate.source,
                createdAt: candidate.created_at
              })
              const triggerJson =
                trigger === undefined
                  ? null
                  : yield* encodeJson(AutomationTriggerContextSchema, trigger)
              const origin = scheduledRunOrigin({
                job: work.job,
                automationId: candidate.task_id,
                occurrenceId: queueOccurrenceId(candidate),
                chainDepth: wakeChainDepth(trigger)
              })
              const taskBinding = yield* captureRunTask({
                sql,
                itemId: origin.kind === RUN_ORIGIN.task ? origin.item_id : undefined
              }).pipe(
                Effect.mapError((cause) =>
                  storeError("claim", "invalid", cause.message, candidate.task_id, cause)
                )
              )
              const inserted = yield* sql<{ readonly id: number }>`
              INSERT INTO automation_runs (
                task_id, automation_ref, chat_run_id, chat_session_id,
                started_at, ended_at, status, result, error, origin, item_id, task_generation,
                purpose, handler, context_mode, trigger_json, input_json, claim_count,
                instruction_revision_id
              )
              VALUES (${candidate.task_id},
                     ${work.ref}, NULL, ${sessionId},
                     ${startedAt}, NULL, 'running', NULL, NULL, ${JSON.stringify(origin)},
                     ${taskBinding?.item_id ?? null}, ${taskBinding?.generation ?? null},
                     ${work.job.purpose}, ${work.handler}, ${work.contextMode}, ${triggerJson},
                     NULL, 1,
                     ${work.instructionRevisionId})
              RETURNING id
            `
              automationRunId = inserted[0]?.id ?? null
              if (automationRunId === null) {
                return yield* storeError(
                  "claim",
                  "storage",
                  "Could not create Automation run",
                  candidate.task_id
                )
              }
              yield* skipRan(sql, context.from_skipped_run, candidate.task_id, automationRunId)
              context = { ...context, automation_run_id: automationRunId }
              const contextJson = yield* encodeQueueContext(context, "claim", candidate.task_id)
              yield* sql`
              UPDATE automation_event_queue
              SET context = ${contextJson}
              WHERE id = ${candidate.id} AND claimed_at = ${stamp}
            `
            } else {
              yield* sql`UPDATE automation_runs SET claim_count = claim_count + 1
                  WHERE id = ${automationRunId} AND status = 'running'`
              const running = yield* sql<{ readonly id: number }>`
              SELECT id FROM automation_runs
              WHERE id = ${automationRunId}
                AND task_id = ${candidate.task_id}
                AND status = 'running'
              LIMIT 1
            `
              if (running.length !== 1) {
                return yield* storeError(
                  "claim",
                  "corrupt",
                  "Automation job points to a missing run",
                  candidate.task_id
                )
              }
            }
            const run = yield* sql<{
              readonly chat_run_id: string | null
              readonly chat_session_id: string | null
              readonly context_mode: AutomationContextMode
              readonly authority: RunAuthorityState | null
              readonly claim_count: number
            }>`
            SELECT attempt.chat_run_id, attempt.chat_session_id, attempt.context_mode,
              attempt.claim_count,
              ${runAuthorityState(sql, sql`chat.metadata_json`, sql`chat.run_id`, sql`chat.session_id`)} AS authority
            FROM automation_runs AS attempt LEFT JOIN chat_runs AS chat ON chat.run_id = attempt.chat_run_id
            WHERE attempt.id = ${automationRunId} LIMIT 1
          `
            const runSnapshot = run[0]
            if (runSnapshot === undefined) {
              return yield* storeError(
                "claim",
                "corrupt",
                "Automation run snapshot is missing",
                candidate.task_id
              )
            }
            const handler = work.handler
            if (!isJobHandlerId(handler)) {
              const fenced = yield* loadFenced(
                {
                  id: String(candidate.id),
                  token: `${automationRunId}|${runSnapshot.claim_count}`
                },
                "claim",
                input.now
              )
              yield* settleFenced(fenced, input.now, "claim", {
                status: "ended",
                outcome: "failed",
                result: null,
                error: unknownHandlerMessage(handler),
                chatRunId: null,
                chatSessionId: null
              })
              continue
            }
            yield* sessionEvents.appendEventInTransaction({
              type: "automation_progress",
              task_id: candidate.task_id,
              status: "starting..."
            })
            const prompt = yield* claimedPrompt(
              owner,
              runSnapshot.context_mode,
              context.trigger_context
            )
            leases.push({
              id: String(candidate.id),
              token: `${automationRunId}|${runSnapshot.claim_count}`,
              attempt: candidate.attempt_count + 1,
              payload: {
                ...work.jobOwner,
                purpose: bound?.purpose ?? work.job.purpose,
                name: work.name,
                automationRunId,
                sessionId,
                prompt,
                model: work.model,
                chatKind: work.chatKind,
                contextMode: runSnapshot.context_mode,
                chatRun: yield* readJobChatRun(runSnapshot, "claim", candidate.task_id),
                occurrence: candidate.source,
                ...(context.scheduled_for === null ? {} : { scheduledFor: context.scheduled_for }),
                triggeringChange: context.triggering_change ?? null,
                prefilter: jobPrefilter(context, input.now),
                ...jobHandler(handler, context)
              },
              leasedAt: Date.parse(stamp),
              expiresAt: Date.parse(stamp) + input.leaseDurationMs
            })
          }
          return leases
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError("claim", "storage", "Could not claim Automation jobs", undefined, cause)
        )
      )
  })
  return { claimEffect, claimedPrompt }
}

const queueNextDueAt = Effect.fn("SqliteAutomationStore.nextDueAt")(function* (
  writer: Pick<Writer, "sql" | "run">,
  now: number
) {
  const at = iso(now)
  const rows = yield* writer
    .run(
      writer.sql<{ readonly due: string | null }>`
        SELECT MIN(due) AS due FROM (
          SELECT next_attempt_at AS due FROM automation_event_queue
          WHERE claimed_at IS NULL AND next_attempt_at > ${at}
          UNION ALL
          SELECT lease_expires_at FROM automation_event_queue
          WHERE claimed_at IS NOT NULL AND lease_expires_at > ${at}
          UNION ALL
          SELECT next_run_at FROM scheduled_tasks
          WHERE purpose IN ('user_automation', 'system') AND enabled = 1 AND next_run_at > ${at}
          UNION ALL
          SELECT next_attempt_at FROM space_tasks
          WHERE ${taskUnfinishedSql()} AND next_attempt_at > ${at}
        )
      `
    )
    .pipe(
      Effect.mapError((cause) =>
        storeError(
          "claim",
          "storage",
          "Could not read the next due Automation job",
          undefined,
          cause
        )
      )
    )
  const due = rows[0]?.due
  if (due === null || due === undefined) return undefined
  const dueMs = Date.parse(due)
  return Number.isFinite(dueMs) ? dueMs : undefined
})

export const makeAutomationJobs = ({
  writer,
  sessionEvents,
  rules,
  diagnostics
}: SettlementDeps): AutomationQueue["Service"]["jobs"] => {
  const sql = writer.sql
  const { loadFenced, settleFenced } = makeFencedOccurrences({ writer, sessionEvents, rules })
  const { completeEffect, failEffect, releaseEffect } = makeAutomationJobSettlement({
    writer,
    sessionEvents,
    rules,
    diagnostics
  })

  const { claimEffect, claimedPrompt } = makeAutomationJobClaim({
    writer,
    sessionEvents,
    rules,
    loadFenced,
    settleFenced
  })
  const recoverExpiredEffect = Effect.fn("SqliteAutomationStore.recoverExpired")(function* () {
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const released = yield* sql<{ readonly id: number }>`
        UPDATE automation_event_queue
        SET claimed_at = NULL, hold_started_at = NULL, lease_expires_at = NULL
        WHERE claimed_at IS NOT NULL
          AND task_id IN (
            SELECT task.task_id FROM scheduled_tasks AS task
            WHERE task.purpose IN ('user_automation', 'system')
              AND ${jobHeldSince(sql, "task")} IS NULL
          )
        RETURNING id
      `
          const cleared = yield* sql<{ readonly task_id: string }>`
        UPDATE scheduled_tasks
        SET job_held_since = NULL
        WHERE ${jobHeldSince(sql, "scheduled_tasks")} IS NOT NULL
          AND purpose IN ('user_automation', 'system')
          AND NOT EXISTS (
            SELECT 1 FROM automation_event_queue AS queue
            WHERE queue.task_id = scheduled_tasks.task_id
              AND queue.claimed_at IS NOT NULL
          )
        RETURNING task_id
      `
          return released.length + cleared.length
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          storeError("recover", "storage", "Could not recover Automation jobs", undefined, cause)
        )
      )
  })

  const renewEffect = Effect.fn("SqliteAutomationStore.renew")(function* (input: JobRenewInput) {
    const parsed = parseLease(input)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const now = Math.max(input.now, yield* Clock.currentTimeMillis)
          const renewed = yield* sql<{ readonly id: number }>`
      UPDATE automation_event_queue
      SET claimed_at = MAX(claimed_at, ${iso(now)}),
          lease_expires_at = MAX(lease_expires_at, ${iso(now + input.leaseDurationMs)})
      WHERE id = ${parsed.queueId} AND lease_expires_at > ${iso(now)}
        AND claimed_at IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM automation_runs
          WHERE id = ${parsed.runId} AND claim_count = ${parsed.claimAttempt}
            AND status = 'running' AND task_id = automation_event_queue.task_id
        )
        AND json_extract(context, '$.automation_run_id') = ${parsed.runId}
      RETURNING id
    `.pipe(
            Effect.mapError((cause) =>
              storeError("renew", "storage", "Could not renew Automation job", undefined, cause)
            )
          )
          const rows =
            renewed.length === 0
              ? []
              : yield* sql<
                  QueueEntry &
                    QueueClaim & {
                      readonly owner: string | null
                      readonly admitted_session_id: string | null
                      readonly bound: string
                    }
                >`
      SELECT ${queueColumns(sql)}, ${ownerJson(sql)} AS owner,
             attempt.chat_session_id AS admitted_session_id,
             ${boundAttemptJson(sql, "attempt")} AS bound
      FROM automation_event_queue AS queue
      ${ownerJoin(sql)}
      JOIN automation_runs AS attempt ON attempt.id = ${parsed.runId}
      WHERE queue.id = ${parsed.queueId}
    `.pipe(
                  Effect.mapError((cause) =>
                    storeError(
                      "renew",
                      "storage",
                      "Could not read renewed Automation job",
                      undefined,
                      cause
                    )
                  )
                )
          const row = rows[0]
          const owner = row === undefined ? undefined : yield* decodeOwner(row, "renew")
          if (
            row === undefined ||
            owner === undefined ||
            row.claimed_at === null ||
            row.lease_expires_at === null
          ) {
            throw new JobLeaseLostError(input.id)
          }
          const bound = yield* decodeOwnedAttempt(row, owner, "renew")
          const work = claimedWork(owner)
          const sessionId =
            owner.kind === JOB_SUBJECT_KIND.task ? row.admitted_session_id : work.chatId
          if (sessionId === null && work.handler === null) throw new JobLeaseLostError(input.id)
          const context = yield* decodeQueueContext(row, "renew")
          const run = yield* sql<{
            readonly chat_run_id: string | null
            readonly chat_session_id: string | null
            readonly context_mode: AutomationContextMode
            readonly authority: RunAuthorityState | null
          }>`
      SELECT attempt.chat_run_id, attempt.chat_session_id, attempt.context_mode,
        ${runAuthorityState(sql, sql`chat.metadata_json`, sql`chat.run_id`, sql`chat.session_id`)} AS authority
      FROM automation_runs AS attempt LEFT JOIN chat_runs AS chat ON chat.run_id = attempt.chat_run_id
      WHERE attempt.id = ${parsed.runId} AND attempt.status = 'running'
        AND attempt.claim_count = ${parsed.claimAttempt}
      LIMIT 1
    `.pipe(
            Effect.mapError((cause) =>
              storeError(
                "renew",
                "storage",
                "Could not read renewed Automation job",
                row.task_id,
                cause
              )
            )
          )
          if (run[0] === undefined) throw new JobLeaseLostError(input.id)
          const prompt = yield* claimedPrompt(owner, run[0].context_mode, context.trigger_context)
          return {
            id: input.id,
            token: input.token,
            attempt: row.attempt_count,
            payload: {
              ...work.jobOwner,
              purpose: bound.purpose,
              name: work.name,
              automationRunId: parsed.runId,
              sessionId,
              prompt,
              model: work.model,
              chatKind: work.chatKind,
              contextMode: run[0].context_mode,
              chatRun: yield* readJobChatRun(run[0], "renew", row.task_id),
              occurrence: row.source,
              ...(context.scheduled_for === null ? {} : { scheduledFor: context.scheduled_for }),
              triggeringChange: context.triggering_change ?? null,
              prefilter: jobPrefilter(context, Date.parse(row.claimed_at)),
              ...(yield* readJobHandler(work.handler, context, "renew", row.task_id))
            },
            leasedAt: Date.parse(row.claimed_at),
            expiresAt: Date.parse(row.lease_expires_at)
          } satisfies ClaimedAutomationJobLease
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof AutomationStoreError
            ? cause
            : storeError("renew", "storage", "Could not renew Automation job", undefined, cause)
        )
      )
  })

  const jobs = {
    recoverExpired: (_now: number) => Effect.runPromise(recoverExpiredEffect()),
    claim: (input: JobClaimInput) => Effect.runPromise(claimEffect(input)),
    renew: (input: JobRenewInput) => Effect.runPromise(renewEffect(input)),
    complete: (input: JobCompleteInput<AutomationJobSettlement>) =>
      Effect.runPromise(completeEffect(input)),
    fail: (input: JobFailInput) => Effect.runPromise(failEffect(input)),
    release: (input: JobReleaseInput) => Effect.runPromise(releaseEffect(input)),
    nextDueAt: (now: number) => Effect.runPromise(queueNextDueAt(writer, now))
  }

  return jobs
}
