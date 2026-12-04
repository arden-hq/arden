import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient } from "effect/unstable/sql"
import type { Statement } from "effect/unstable/sql/Statement"
import {
  AUTOMATION_OCCURRENCE,
  type AutomationTriggerContext
} from "@arden-hq/protocol/automations"
import { Clock, Effect, Option } from "effect"
import { JobLeaseLostError, type JobLeaseRef } from "@arden-hq/jobs"

import type { AutomationQueueSource } from "../automations/store.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { EVENTS_PER_SOURCE } from "../automations/event-batch.js"
import { WorkStoreError } from "../work/store.js"
import {
  batchSize,
  countsAsRun,
  eventBatchOf,
  ownerJoin,
  type QueueContext,
  QueueContextSchema,
  queuedEventType,
  triggerContextForClaim
} from "./automation-rows.js"
import { decodeJson, encodeJson } from "./json.js"
import { iso } from "../../runtime/clock.js"
import { producerAutomationId } from "../automations/event-cause.js"
import { readScheduledIdentity } from "./run-context.js"

export const parseLease = (input: {
  readonly id: string
  readonly token: string
}): { queueId: number; runId: number; claimAttempt: number } => {
  const queueId = Number(input.id)
  const separator = input.token.indexOf("|")
  const runId = Number(separator < 0 ? "" : input.token.slice(0, separator))
  const claimAttempt = Number(separator < 0 ? "" : input.token.slice(separator + 1))
  if (
    !Number.isSafeInteger(queueId) ||
    queueId < 1 ||
    !Number.isSafeInteger(runId) ||
    runId < 1 ||
    !Number.isSafeInteger(claimAttempt) ||
    claimAttempt < 1
  ) {
    throw new JobLeaseLostError(input.id)
  }
  return { queueId, runId, claimAttempt }
}

export const assertAutomationLease = Effect.fn("AutomationLease.assert")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly lease: JobLeaseRef
    readonly automationId: string
    readonly attemptId: number
    readonly sessionId: string
  }
) {
  const failure = () =>
    new WorkStoreError({ reason: "conflict", message: "The Automation lease is no longer current" })
  const parsed = yield* Effect.try({ try: () => parseLease(options.lease), catch: failure })
  if (parsed.runId !== options.attemptId) return yield* failure()
  yield* readScheduledIdentity({
    sql,
    automationId: options.automationId,
    attemptId: options.attemptId
  })
  const live = yield* sql`SELECT 1 FROM automation_event_queue AS queue
    JOIN automation_runs AS attempt ON attempt.id = ${options.attemptId} AND attempt.task_id = queue.task_id
    ${ownerJoin(sql)}
    JOIN sessions AS session ON session.session_id = ${options.sessionId}
      AND ((task.task_id IS NOT NULL
          AND (session.origin_automation_id = queue.task_id OR session.session_id = task.thread_id))
        OR (item.item_id IS NOT NULL AND attempt.item_id = item.item_id
          AND session.session_id = attempt.chat_session_id
          AND session.origin_automation_id = queue.task_id AND session.session_type = 'channel'))
    WHERE queue.id = ${parsed.queueId} AND queue.task_id = ${options.automationId} AND session.archived_at IS NULL
      AND queue.lease_expires_at > ${iso(yield* Clock.currentTimeMillis)} AND queue.claimed_at IS NOT NULL
      AND attempt.claim_count = ${parsed.claimAttempt}
      AND json_extract(queue.context, '$.automation_run_id') = attempt.id AND attempt.status = 'running'`
  if (live.length === 0) return yield* failure()
})

export const jobMayPublish = Effect.fn("AutomationLease.mayPublish")(function* (
  sql: SqlClient.SqlClient,
  options: {
    readonly lease: JobLeaseRef
    readonly automationId: string
    readonly attemptId: number
  }
) {
  const parsed = yield* Effect.option(Effect.try(() => parseLease(options.lease)))
  if (Option.isNone(parsed) || parsed.value.runId !== options.attemptId) return false
  const live = yield* sql`SELECT 1 FROM automation_event_queue AS queue
    JOIN automation_runs AS attempt ON attempt.id = ${options.attemptId}
      AND attempt.task_id = queue.task_id
    JOIN scheduled_tasks AS task ON task.task_id = queue.task_id AND task.enabled = 1
    WHERE queue.id = ${parsed.value.queueId} AND queue.task_id = ${options.automationId}
      AND queue.claimed_at IS NOT NULL
      AND queue.lease_expires_at > ${iso(yield* Clock.currentTimeMillis)}
      AND attempt.claim_count = ${parsed.value.claimAttempt} AND attempt.status = 'running'
      AND json_extract(queue.context, '$.automation_run_id') = attempt.id`
  return live.length > 0
})

export interface QueueWriter {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}

export interface QueueEntry {
  readonly automationId: string
  readonly source: AutomationQueueSource
  readonly key: string
  readonly context: QueueContext
  readonly dueAt?: number
  readonly pending: "add" | "replace" | "merge"
  readonly once?: string
}

const DEDUPE_KEEP_MS = 7 * 24 * 60 * 60_000

const firedByTrigger = (source: AutomationQueueSource): boolean =>
  source === AUTOMATION_OCCURRENCE.event ||
  source === AUTOMATION_OCCURRENCE.idle ||
  source === AUTOMATION_OCCURRENCE.count

export const freshRow = (sql: SqlClient.SqlClient): Statement<Row> =>
  sql`claimed_at IS NULL AND attempt_count = 0
    AND json_extract(context, '$.automation_run_id') IS NULL`

export const cooldownEnd = Effect.fn("AutomationQueue.cooldownEnd")(function* (
  sql: SqlClient.SqlClient,
  automationId: string
) {
  const rows = yield* sql<{ readonly minutes: number | null; readonly ended: string | null }>`
    SELECT (SELECT task.cooldown_minutes FROM scheduled_tasks AS task
        WHERE task.task_id = ${automationId} AND task.purpose IN ('user_automation', 'system')) AS minutes,
      -- Newest first through idx_automation_runs_task_ended, stopping at the
      -- first run that counts, instead of reading every run of the Automation.
      (SELECT run.ended_at FROM automation_runs AS run
        WHERE run.task_id = ${automationId} AND run.ended_at IS NOT NULL
          AND ${countsAsRun(sql, sql`run`)}
        ORDER BY run.ended_at DESC LIMIT 1) AS ended`
  const row = rows[0]
  if (row === undefined || row.minutes === null || row.minutes <= 0 || row.ended === null)
    return undefined
  const endedMs = Date.parse(row.ended)
  return Number.isFinite(endedMs) ? endedMs + row.minutes * 60_000 : undefined
})

export const holdForCooldown = Effect.fn("AutomationQueue.holdForCooldown")(function* (
  sql: SqlClient.SqlClient,
  row: { readonly id: number; readonly task_id: string; readonly source: AutomationQueueSource },
  nowMs: number
) {
  if (!firedByTrigger(row.source)) return false
  const until = yield* cooldownEnd(sql, row.task_id)
  if (until === undefined || until <= nowMs) return false
  yield* sql`UPDATE automation_event_queue SET next_attempt_at = ${iso(until)} WHERE id = ${row.id}`
  return true
})

export const enqueue = Effect.fn("AutomationQueue.enqueue")(function* (
  { sql, sessionEvents }: QueueWriter,
  entry: QueueEntry
) {
  const nowMs = yield* Clock.currentTimeMillis
  const now = iso(nowMs)
  const cooldown = firedByTrigger(entry.source)
    ? yield* cooldownEnd(sql, entry.automationId)
    : undefined
  const asked = entry.dueAt ?? nowMs
  const dueMs = Math.max(asked, cooldown ?? asked)
  const due = dueMs > nowMs || entry.dueAt !== undefined ? iso(dueMs) : null
  const written = entry.pending === "add" ? undefined : yield* replacePending(sql, entry, due)
  if (entry.once !== undefined) {
    yield* sql`DELETE FROM automation_event_dedupe WHERE seen_at < ${iso(nowMs - DEDUPE_KEEP_MS)}`
    const claimed = yield* sql<{ readonly task_id: string }>`
      INSERT INTO automation_event_dedupe (task_id, event_key, seen_at)
      VALUES (${entry.automationId}, ${entry.once}, ${now})
      ON CONFLICT (task_id, event_key) DO NOTHING
      RETURNING task_id`
    if (written === undefined && claimed.length === 0) return false
  }
  if (written === undefined) {
    const context = yield* encodeJson(QueueContextSchema, entry.context)
    yield* sql`
      INSERT INTO automation_event_queue (
        task_id, source, event_key, context, created_at, claimed_at,
        attempt_count, last_error, next_attempt_at
      ) VALUES (
        ${entry.automationId}, ${entry.source}, ${entry.key}, ${context}, ${now},
        NULL, 0, NULL, ${due}
      )`
  }
  if (entry.source === AUTOMATION_OCCURRENCE.event) yield* capWaitingEvents(sql, entry)
  const cause = queuedCause(entry)
  yield* sessionEvents.appendEventInTransaction({
    type: "automation_queued",
    event_type: cause.eventType,
    event_key: entry.key,
    queued: 1,
    produced_by: cause.producedBy,
    chain_depth: cause.chainDepth
  })
  return true
})

const capWaitingEvents = Effect.fn("AutomationQueue.capWaitingEvents")(function* (
  sql: SqlClient.SqlClient,
  entry: QueueEntry
) {
  const snapshot = entry.context.trigger_context_snapshot
  if (snapshot?.source !== AUTOMATION_OCCURRENCE.event) return
  const type = snapshot.event_type
  const waiting = sql`task_id = ${entry.automationId} AND source = 'event' AND ${freshRow(sql)}
    AND ${queuedEventType(sql)} = ${type}`
  const total = (yield* sql<{ readonly n: number }>`
    SELECT COUNT(*) AS n FROM automation_event_queue WHERE ${waiting}`)[0]?.n
  if (total === undefined || total <= EVENTS_PER_SOURCE) return
  const extra = yield* sql<{ readonly id: number; readonly context: string }>`
    SELECT id, context FROM automation_event_queue WHERE ${waiting}
    ORDER BY id DESC LIMIT -1 OFFSET ${EVENTS_PER_SOURCE}`
  const newest = (yield* sql<{ readonly id: number; readonly context: string }>`
    SELECT id, context FROM automation_event_queue WHERE ${waiting}
    ORDER BY id DESC LIMIT 1`)[0]
  if (newest === undefined) return
  const dropped = yield* Effect.forEach(extra, (row) => decodeJson(QueueContextSchema, row.context))
  const kept = yield* decodeJson(QueueContextSchema, newest.context)
  const batch = eventBatchOf(kept)
  if (batch === undefined) return
  const pausedSince = [kept, ...dropped]
    .flatMap((context) => context.event_batch?.paused_since ?? [])
    .toSorted()[0]
  const omitted =
    batch.omitted +
    dropped.reduce(
      (sum, row) => sum + batchSize(row.event_batch) + (row.event_batch?.omitted ?? 0),
      0
    )
  const next: QueueContext = {
    ...kept,
    event_batch: {
      ...batch,
      omitted,
      ...(pausedSince === undefined ? {} : { paused_since: pausedSince })
    }
  }
  yield* sql`DELETE FROM automation_event_queue WHERE id IN ${sql.in(extra.map(({ id }) => id))}`
  yield* sql`UPDATE automation_event_queue
    SET context = ${yield* encodeJson(QueueContextSchema, next)} WHERE id = ${newest.id}`
})

const replacePending = Effect.fn("AutomationQueue.replacePending")(function* (
  sql: SqlClient.SqlClient,
  entry: QueueEntry,
  due: string | null
) {
  const pending = yield* sql<{
    readonly id: number
    readonly context: string
    readonly created_at: string
  }>`
    SELECT id, context, created_at FROM automation_event_queue
    WHERE task_id = ${entry.automationId} AND source = ${entry.source}
      AND event_key = ${entry.key} AND ${freshRow(sql)}
    ORDER BY id LIMIT 1`
  const row = pending[0]
  if (row === undefined) return undefined
  const context =
    entry.pending === "merge"
      ? mergedContext(entry, yield* decodeJson(QueueContextSchema, row.context), row.created_at)
      : entry.context
  yield* sql`UPDATE automation_event_queue
    SET context = ${yield* encodeJson(QueueContextSchema, context)}, next_attempt_at = ${due}
    WHERE id = ${row.id}`
  return row.id
})

const mergedContext = (
  entry: QueueEntry,
  prior: QueueContext,
  priorCreatedAt: string
): QueueContext => {
  const before = triggerContextForClaim({
    context: prior,
    source: entry.source,
    createdAt: priorCreatedAt
  })
  const causes = [before, entry.context.trigger_context_snapshot].flatMap(
    (trigger): ReadonlyArray<Exclude<AutomationTriggerContext, { source: "coalesced" }>> => {
      if (trigger === undefined) return []
      return trigger.source === AUTOMATION_OCCURRENCE.coalesced ? trigger.causes : [trigger]
    }
  )
  const [first, ...rest] = causes
  return {
    ...prior,
    ...entry.context,
    ...(first === undefined
      ? {}
      : {
          trigger_context_snapshot:
            rest.length === 0
              ? first
              : { source: "coalesced", queued_at: priorCreatedAt, causes: [first, ...rest] }
        })
  }
}

const queuedCause = (entry: QueueEntry) => {
  const snapshot = entry.context.trigger_context_snapshot
  return snapshot?.source === AUTOMATION_OCCURRENCE.event
    ? {
        eventType: snapshot.event_type,
        producedBy: producerAutomationId(snapshot.produced_by),
        chainDepth: snapshot.chain_depth
      }
    : { eventType: entry.source, producedBy: null, chainDepth: 0 }
}
