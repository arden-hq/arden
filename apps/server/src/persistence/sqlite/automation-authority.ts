import type { SqlClient, Statement } from "effect/unstable/sql"
import type { Statement as AutomationRemovalStatement } from "effect/unstable/sql/Statement"
import { DateTime, Effect } from "effect"

import type { AutomationQueueSource } from "../automations/store.js"
import type { JobPurpose } from "../job-classification.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import {
  announceEnded,
  endAutomationRun,
  type EndedAutomationRun
} from "./automation-run-outcome.js"
import { appendRunsFencedInTransaction, closeRunAsks } from "./run-cause.js"
import { dropMeasuredRows } from "./automation-trigger-arming.js"
import { freshRow } from "./automation-enqueue.js"
import { openPendingApprovalSql } from "./status-sets.js"
import { openRunSince } from "./automation-rows.js"
import { runHoldsWorkSql } from "./run-liveness.js"
import { userAutomationSql } from "./authority-sql.js"

const worksFor = (sql: SqlClient.SqlClient, metadata: Statement.Fragment, automationId: string) =>
  sql`COALESCE(json_extract(${metadata}, '$.run_policy.automation_id'),
    json_extract(${metadata}, '$.automation.task_id')) = ${automationId}`

export const revokeAutomationWork = Effect.fn("AutomationAuthority.revoke")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly automationId: string
  readonly settlingRunId?: string | undefined
}) {
  const { sql, automationId } = options
  const now = DateTime.formatIso(yield* DateTime.now)
  const fenced = yield* sql<{
    readonly run_id: string
    readonly session_id: string
  }>`UPDATE chat_runs SET metadata_json = json_set(metadata_json, '$.cancelled_by_run_id',
      COALESCE(json_extract(metadata_json, '$.cancelled_by_run_id'), run_id))
    WHERE ${runHoldsWorkSql(sql, "chat_runs")}
      AND ${worksFor(sql, sql`metadata_json`, automationId)}
      AND run_id IS NOT ${options.settlingRunId ?? null}
    RETURNING run_id, session_id`
  yield* appendRunsFencedInTransaction(sql, options.sessionEvents, fenced)
  yield* closeRunAsks({
    sql,
    runs: sql`SELECT run.run_id FROM (
        SELECT run_id FROM run_questions WHERE resolution IS NULL AND closed_at IS NULL
        UNION SELECT run_id FROM pending_approvals WHERE ${openPendingApprovalSql()}
      ) AS asking JOIN chat_runs AS run ON run.run_id = asking.run_id
      WHERE ${worksFor(sql, sql`run.metadata_json`, automationId)}
        AND run.run_id IS NOT ${options.settlingRunId ?? null}`,
    now
  })
  const retired = yield* sql<{
    readonly id: number
    readonly purpose: JobPurpose
    readonly chat_run_id: string | null
    readonly chat_session_id: string | null
  }>`SELECT attempt.id, attempt.purpose, attempt.chat_run_id, attempt.chat_session_id
    FROM automation_runs AS attempt
    WHERE attempt.task_id = ${automationId} AND attempt.status = 'running'
      AND NOT EXISTS (SELECT 1 FROM chat_runs AS run
        WHERE json_extract(run.metadata_json, '$.run_context.origin') = json(attempt.origin))`
  for (const attempt of retired) {
    const run: EndedAutomationRun = {
      id: attempt.id,
      outcome: "superseded",
      endedAt: now,
      result: null,
      error: "Automation authority changed before Run admission",
      chatRunId: attempt.chat_run_id,
      chatSessionId: attempt.chat_session_id,
      skip: null
    }
    yield* endAutomationRun(sql, run)
    yield* announceEnded(options.sessionEvents, { automationId, purpose: attempt.purpose, run })
  }
  if (retired.length > 0) {
    yield* sql`DELETE FROM automation_event_queue WHERE task_id = ${automationId}
      AND json_extract(context, '$.automation_run_id') IN ${sql.in(retired.map((row) => row.id))}`
  }
})

type AutomationHalt = "pause" | "hold" | "stop"

const DROPS: Readonly<Record<AutomationHalt, ReadonlyArray<AutomationQueueSource>>> = {
  ["pause"]: ["scheduled", "wake"],
  ["hold"]: [],
  ["stop"]: ["scheduled", "wake", "event", "idle", "count", "manual"]
}

export const haltAutomation = Effect.fn("AutomationHalt.halt")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly automationId: string
  readonly halt: AutomationHalt
  readonly settlingRunId?: string | undefined
}) {
  const { sql, automationId, halt } = options
  const pausedAt =
    halt === "pause"
      ? sql`COALESCE(paused_at, ${DateTime.formatIso(yield* DateTime.now)})`
      : sql`NULL`
  yield* sql`UPDATE scheduled_tasks
    SET enabled = 0, next_run_at = NULL, paused_at = ${pausedAt}, auto_resume_at = NULL
    WHERE task_id = ${automationId} AND purpose IN ('user_automation', 'system')`
  yield* haltWork(options)
})

export const haltWork = Effect.fn("AutomationHalt.haltWork")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly automationId: string
  readonly halt: AutomationHalt
  readonly settlingRunId?: string | undefined
}) {
  const { sql, automationId, halt } = options
  if (halt !== "hold")
    yield* revokeAutomationWork({
      sql,
      sessionEvents: options.sessionEvents,
      automationId,
      settlingRunId: options.settlingRunId
    })
  const drops = DROPS[halt]
  if (halt === "pause") yield* dropMeasuredRows(sql, automationId)
  if (drops.length === 0) return
  if (drops.includes("manual")) {
    const at = DateTime.formatIso(yield* DateTime.now)
    yield* sql`UPDATE automation_runs
      SET skip_json = json_set(skip_json, '$.run_with_event', json_object('kind', 'cancelled', 'at', ${at}))
      WHERE task_id = ${automationId}
        AND id IN (SELECT json_extract(queue.context, '$.from_skipped_run')
          FROM automation_event_queue AS queue
          WHERE queue.task_id = ${automationId} AND ${freshRow(sql)} AND queue.source = 'manual')`
  }
  yield* sql`DELETE FROM automation_event_queue
    WHERE task_id = ${automationId} AND ${freshRow(sql)} AND source IN ${sql.in(drops)}`
})

export const deleteAutomationRow = Effect.fn("AutomationRemoval.delete")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly automationId: string
  readonly settlingRunId?: string | undefined
}) {
  const { sql, automationId } = options
  yield* revokeAutomationWork({
    sql,
    sessionEvents: options.sessionEvents,
    automationId,
    settlingRunId: options.settlingRunId
  })
  yield* sql`DELETE FROM automation_event_queue WHERE task_id = ${automationId}`
  yield* sql`DELETE FROM automation_event_dedupe WHERE task_id = ${automationId}`
  yield* sql`DELETE FROM automation_count_state WHERE task_id = ${automationId}`
  yield* sql`DELETE FROM scheduled_tasks WHERE task_id = ${automationId}`
  yield* sql`UPDATE sessions SET archived_at = COALESCE(archived_at, ${DateTime.formatIso(yield* DateTime.now)}),
      metadata = json_remove(metadata, '$.archived_with_space')
    WHERE origin_automation_id = ${automationId} AND session_type = 'channel'
      AND (archived_at IS NULL OR json_extract(metadata, '$.archived_with_space') = 1)`
})

export const automationsOfChat = (
  sql: SqlClient.SqlClient,
  sessionId: string
): AutomationRemovalStatement<{
  readonly task_id: string
  readonly name: string
  readonly running: number
}> =>
  sql<{
    readonly task_id: string
    readonly name: string
    readonly running: number
  }>`SELECT task_id, name, ${openRunSince(sql, sql`task.task_id`)} IS NOT NULL AS running
      FROM scheduled_tasks AS task
      WHERE thread_id = ${sessionId} AND ${userAutomationSql()}
      ORDER BY task_id`

export const deleteAutomationsOfChat = Effect.fn("AutomationRemoval.ofChat")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly sessionId: string
}) {
  const automations = yield* automationsOfChat(options.sql, options.sessionId)
  const running = automations.filter((automation) => automation.running !== 0)
  if (running.length > 0)
    return {
      kind: "running" as const,
      names: running.map((automation) => automation.name)
    }
  for (const automation of automations)
    yield* deleteAutomationRow({ ...options, automationId: automation.task_id })
  return {
    kind: "deleted" as const,
    names: automations.map((automation) => automation.name)
  }
})
