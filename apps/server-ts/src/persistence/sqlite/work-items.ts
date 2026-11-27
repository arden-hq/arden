import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import { CHAT_RUN_ERROR_CODE, inTaskWords } from "@arden-hq/protocol/chat"
import { DateTime, Effect, Schema } from "effect"
import {
  SOURCE_KIND,
  SPACE_TASK_RUNS_IN,
  type SpaceTaskActivity,
  type SpaceTaskRunsIn,
  type SpaceTaskStopKind,
  TASK_ACTIVITY
} from "@arden-hq/protocol/spaces/work"
import { SpaceTaskCaptureSchema } from "@arden-hq/protocol/effect/spaces/work"

import type { QueueWriter } from "./automation-enqueue.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { Writer } from "./deps.js"
import { activeRunStatusList, STORED_RUN_STATUS, type StoredRunStatus } from "./status-sets.js"
import { captureRunTask } from "./run-context.js"
import { countsAsRun } from "./automation-rows.js"
import { decodeJson } from "./json.js"
import { inArdenWords } from "../restart-notice.js"
import { quietRunOutcome } from "./run-ending.js"
import { readTaskState } from "../work/task-state.js"
import { readTaskWorkerContext } from "./space-jobs.js"
import { taskHasHold, taskMayWakeSql, workError } from "./work-records.js"
import { taskOpenSql, taskUnfinishedSql } from "./task-status-sql.js"
import {
  type AddedTaskHistory,
  blockTaskOnYou,
  BUDGET_SPENT,
  failureWords,
  hasPendingTaskQuestion,
  journalTaskHistory,
  stoppedSinceMovedSql,
  TASK_STOP_CAUSE,
  type TaskStopCause
} from "./task-next-move.js"
import { type SpentScope, type WorkStore, WorkStoreError } from "../work/store.js"
import {
  type TaskRecord,
  TaskRecordSchema,
  TaskResultRecordSchema,
  type TaskSourceRecord,
  TaskSourceRecordSchema
} from "../work/task-record.js"
import { userChatSql } from "./chat-ownership.js"

export const isOrdinaryChat = Effect.fn("InChatTask.isOrdinaryChat")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql`SELECT 1 FROM sessions AS chat
    WHERE chat.session_id = ${sessionId} AND ${userChatSql("chat")}
      AND chat.parent_session_id IS NULL AND chat.archived_at IS NULL
      AND NOT EXISTS (SELECT 1 FROM space_conversations AS conversation
        WHERE conversation.session_id = chat.session_id)`.pipe(
    Effect.mapError((cause) => workError("storage", "Could not read the chat", cause))
  )
  return rows.length > 0
})

export const requireInChatHome = Effect.fn("InChatTask.requireHome")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly sessionId: string
    readonly itemId?: string
  }
) {
  const rows = yield* sql<{
    readonly space_conversation: number
    readonly taken: number
  }>`
    SELECT
      EXISTS (SELECT 1 FROM space_conversations AS conversation
        WHERE conversation.session_id = chat.session_id) AS space_conversation,
      EXISTS (SELECT 1 FROM space_tasks AS other
        WHERE other.home_session_id = chat.session_id AND other.runs_in = 'chat'
          AND ${taskUnfinishedSql("other")}
          AND other.item_id IS NOT ${input.itemId ?? null}) AS taken
    FROM sessions AS chat
    WHERE chat.session_id = ${input.sessionId} AND ${userChatSql("chat")} AND chat.archived_at IS NULL
  `.pipe(Effect.mapError((cause) => workError("storage", "Could not read the chat", cause)))
  const chat = rows[0]
  if (chat === undefined) return yield* workError("invalid", "A Task runs only in an ordinary chat")
  if (chat.space_conversation === 1)
    return yield* workError(
      "invalid",
      "A Space's own chat never works a Task in place; it runs in the background"
    )
  if (chat.taken === 1)
    return yield* workError("conflict", "This chat already works on another Task")
})

export const ensureTaskBudget = Effect.fn("InChatTask.ensureBudget")(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  tokenLimit: number | null
) {
  yield* sql`
    INSERT INTO execution_budgets (budget_id, task_item_id, token_limit)
    VALUES (${`task:${itemId}`}, ${itemId}, ${tokenLimit})
    ON CONFLICT (task_item_id) WHERE task_item_id IS NOT NULL
      DO UPDATE SET token_limit = excluded.token_limit
  `.pipe(
    Effect.mapError((cause) => workError("storage", "Could not keep the Task's budget", cause))
  )
})

export const liftsBudgetStop = (
  tokensUsed: number | undefined,
  tokenLimit: number | null
): boolean => tokensUsed !== undefined && (tokenLimit === null || tokenLimit > tokensUsed)

const spentScopeSql = (sql: SqlClient.SqlClient, scope: SpentScope) => {
  if ("runId" in scope)
    return sql`budget.budget_id = (SELECT json_extract(run.metadata_json, '$.run_policy.budget_id')
      FROM chat_runs AS run WHERE run.run_id = ${scope.runId})`
  if ("sessionId" in scope)
    return sql`item.home_session_id = ${scope.sessionId} AND item.runs_in = 'chat'`
  return sql`item.item_id = ${scope.itemId}`
}

export const stopSpentTasks = Effect.fn("InChatTask.stopSpent")(function* (
  { sql, sessionEvents }: QueueWriter,
  scope: SpentScope,
  now: string
) {
  const stopped = yield* blockTaskOnYou(sql, {
    at: now,
    fence: false,
    where: sql`item_id IN (
      SELECT item.item_id FROM space_tasks AS item
      JOIN execution_budgets AS budget ON budget.task_item_id = item.item_id
      WHERE ${spentScopeSql(sql, scope)} AND ${taskOpenSql("item")} AND item.blocked = 0
        AND budget.token_limit IS NOT NULL AND budget.tokens_used >= budget.token_limit)`
  }).pipe(Effect.mapError((cause) => workError("storage", "Could not stop a spent Task", cause)))
  for (const task of stopped)
    yield* sql<AddedTaskHistory>`INSERT INTO space_task_events (space_id, item_id, run_ref, operation_index, event_type,
        summary, created_at)
      VALUES (${task.space_id}, ${task.item_id}, NULL, NULL, 'blocked', ${BUDGET_SPENT}, ${now})
      RETURNING event_id, item_id, run_ref`.pipe(
      Effect.flatMap((added) => journalTaskHistory(sql, sessionEvents, added)),
      Effect.mapError((cause) => workError("storage", "Could not record a spent Task", cause))
    )
  return stopped
})

const workingOnTaskSql = (
  sql: SqlClient.SqlClient,
  item: Statement.Fragment,
  home: Statement.Fragment,
  where: SpaceTaskRunsIn
) => {
  const inChat = sql`COALESCE(json_extract(working.metadata_json, '$.run_context.origin.kind') = 'chat'
    AND json_extract(working.metadata_json, '$.run_context.origin.session_id') = ${home}, 0)`
  return sql`json_extract(working.metadata_json, '$.run_context.task.item_id') = ${item}
    AND working.status IN ${activeRunStatusList}
    AND ${inChat} = ${where === SPACE_TASK_RUNS_IN.chat ? 1 : 0}`
}

const activeTaskRunsSql = (sql: SqlClient.SqlClient, itemId: string) => sql`
  SELECT run_id FROM chat_runs
  WHERE status IN ${activeRunStatusList}
    AND json_extract(metadata_json, '$.run_context.task.item_id') = ${itemId}
  ORDER BY started_at, run_id`

const runnableInChatSql = (sql: SqlClient.SqlClient, now: string) => sql`
  item.runs_in = 'chat' AND ${taskMayWakeSql(sql, "item")}
  AND NOT ${hasPendingTaskQuestion(sql, sql`item.item_id`)}
  AND NOT ${stoppedSinceMovedSql(sql, sql`item.item_id`)}
  AND NOT EXISTS (SELECT 1 FROM chat_runs AS working
    WHERE ${workingOnTaskSql(sql, sql`item.item_id`, sql`item.home_session_id`, SPACE_TASK_RUNS_IN.background)})
  AND (item.next_attempt_at IS NULL OR item.next_attempt_at <= ${now})
  AND NOT EXISTS (SELECT 1 FROM execution_budgets AS budget
    WHERE budget.task_item_id = item.item_id AND budget.token_limit IS NOT NULL
      AND budget.tokens_used >= budget.token_limit)
  AND EXISTS (SELECT 1 FROM sessions AS chat
    WHERE chat.session_id = item.home_session_id AND chat.archived_at IS NULL)`

export const bindInChatTask = Effect.fn("InChatTask.bind")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly itemId: string; readonly sessionId: string }
) {
  const at = DateTime.formatIso(yield* DateTime.now)
  const homes = yield* sql<{ readonly space_id: string | null; readonly runnable: number }>`
    SELECT item.space_id, (${runnableInChatSql(sql, at)}) AS runnable FROM space_tasks AS item
    WHERE item.item_id = ${input.itemId} AND item.home_session_id = ${input.sessionId}
      AND item.runs_in = 'chat'
  `.pipe(Effect.mapError((cause) => workError("storage", "Could not read the Task", cause)))
  const home = homes[0]
  if (home === undefined)
    return yield* workError("conflict", "The Task no longer runs in this chat")
  if (home.runnable !== 1) return yield* workError("conflict", "The Task has no step to take now")
  return yield* captureRunTask({ sql, itemId: input.itemId, spaceId: home.space_id })
})

const readSteps = (sql: SqlClient.SqlClient, where: Statement.Fragment, now: string) =>
  sql<{
    readonly item_id: string
    readonly home_session_id: string
    readonly text: string
    readonly approval_mode: string | null
  }>`
    SELECT item.item_id, item.home_session_id, item.text,
      (SELECT json_extract(chat.metadata, '$.approval_mode') FROM sessions AS chat
        WHERE chat.session_id = item.home_session_id) AS approval_mode
    FROM space_tasks AS item
    WHERE ${where} AND ${runnableInChatSql(sql, now)}
    ORDER BY item.updated_at, item.item_id
  `.pipe(
    Effect.map((rows) =>
      rows.map((row) => ({
        itemId: row.item_id,
        sessionId: row.home_session_id,
        text: row.text,
        approvalMode: row.approval_mode
      }))
    ),
    Effect.mapError((cause) => workError("storage", "Could not read the chat's Task", cause))
  )

const nextInChatStep = (
  sql: SqlClient.SqlClient,
  scope: { readonly sessionId: string } | { readonly itemId: string },
  now: string
) =>
  readSteps(
    sql,
    "sessionId" in scope
      ? sql`item.home_session_id = ${scope.sessionId}`
      : sql`item.item_id = ${scope.itemId}`,
    now
  ).pipe(Effect.map((steps) => steps[0]))

const idleInChatSteps = (sql: SqlClient.SqlClient, now: string) =>
  readSteps(
    sql,
    sql`NOT EXISTS (SELECT 1 FROM chat_runs AS run
      WHERE run.session_id = item.home_session_id AND run.status IN ${activeRunStatusList})
    -- An answer on its way carries the Task on.
    AND NOT EXISTS (SELECT 1 FROM automation_deliveries AS delivery
      WHERE delivery.status = 'pending' AND json_extract(delivery.payload, '$.kind') = 'answer'
        AND json_extract(delivery.payload, '$.sessionId') = item.home_session_id)`,
    now
  )

const readChatTask = Effect.fn("InChatTask.readChatTask")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql<{ readonly item_id: string; readonly stable_key: string }>`
    SELECT item_id, stable_key FROM space_tasks
    WHERE home_session_id = ${sessionId} AND runs_in = 'chat'
      AND ${taskUnfinishedSql()}
    LIMIT 1
  `.pipe(Effect.mapError((cause) => workError("storage", "Could not read the chat's Task", cause)))
  const row = rows[0]
  if (row === undefined) return undefined
  const task = yield* readTaskWorkerContext(sql, row.item_id).pipe(
    Effect.mapError((cause) => workError("storage", "Could not read the chat's Task", cause))
  )
  if (task === undefined) return undefined
  return { key: row.stable_key, task }
})

export const makeInChatTaskStore = (options: {
  readonly writer: Writer
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}): Pick<
  WorkStore["Service"],
  "stopSpent" | "nextInChat" | "idleInChat" | "chatTask" | "runsInChat" | "activeTaskRuns"
> => {
  const { writer } = options
  const sql = writer.sql
  const now = DateTime.now.pipe(Effect.map(DateTime.formatIso))
  return {
    stopSpent: (scope) =>
      writer
        .transact(
          Effect.gen(function* () {
            yield* stopSpentTasks({ sql, sessionEvents: options.sessionEvents }, scope, yield* now)
          })
        )
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof WorkStoreError
              ? cause
              : workError("storage", "Could not check the Task's budget", cause)
          )
        ),
    nextInChat: (scope) => now.pipe(Effect.flatMap((at) => nextInChatStep(sql, scope, at))),
    idleInChat: () => now.pipe(Effect.flatMap((at) => idleInChatSteps(sql, at))),
    chatTask: (sessionId) => readChatTask(sql, sessionId),
    runsInChat: (itemId) =>
      sql`SELECT 1 FROM space_tasks WHERE item_id = ${itemId} AND runs_in = 'chat'`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError((cause) =>
          workError("storage", "Could not read where the Task runs", cause)
        )
      ),
    activeTaskRuns: (itemId) =>
      sql<{ readonly run_id: string }>`${activeTaskRunsSql(sql, itemId)}`.pipe(
        Effect.map((rows) => rows.map((row) => row.run_id)),
        Effect.mapError((cause) => workError("storage", "Could not read the Task's runs", cause))
      )
  }
}

export const workActivitySql = (
  sql: SqlClient.SqlClient,
  task: Statement.Fragment
): Statement.Statement<Row> => sql`CASE
      WHEN ${task}.status <> 'open' THEN 'idle'
      WHEN ${hasPendingTaskQuestion(sql, sql`${task}.item_id`)} THEN 'needs_you'
      WHEN ${taskHasHold(sql, task)} THEN 'on_hold'
      WHEN EXISTS (SELECT 1 FROM chat_runs AS r
        WHERE json_extract(r.metadata_json, '$.run_context.task.item_id') = +${task}.item_id
          AND json_extract(r.metadata_json, '$.run_context.task.generation') = ${task}.generation
          AND r.status IN ${activeRunStatusList}) THEN 'working'
      -- A Task that runs in its chat moves on with any turn there.
      WHEN ${task}.runs_in = 'chat' AND ${task}.owner = 'worker' AND ${task}.blocked = 0
        AND EXISTS (SELECT 1 FROM chat_runs AS r
          WHERE r.session_id = ${task}.home_session_id AND r.status IN ${activeRunStatusList}) THEN 'working'
      WHEN ${task}.blocked = 1 THEN 'waiting'
      WHEN (SELECT r.status FROM automation_runs AS r WHERE r.item_id = ${task}.item_id
        AND r.task_generation = ${task}.generation AND ${countsAsRun(sql, sql`r`)} ORDER BY r.id DESC LIMIT 1)
        IN ('failed', 'interrupted', 'cancelled') THEN 'stopped'
      WHEN ${task}.owner = 'worker' AND ${task}.next_attempt_at IS NULL
        AND EXISTS (SELECT 1 FROM chat_runs AS r
          WHERE json_extract(r.metadata_json, '$.run_context.task.item_id') = +${task}.item_id)
        AND NOT EXISTS (SELECT 1 FROM automation_event_queue AS pending
          WHERE pending.task_id = 'task:' || ${task}.item_id)
        AND NOT EXISTS (SELECT 1 FROM automation_deliveries AS answer
          WHERE answer.status = 'pending' AND json_extract(answer.payload, '$.kind') = 'answer'
            AND json_extract(answer.payload, '$.context.task.item_id') = ${task}.item_id) THEN 'stopped'
      ELSE 'idle' END`

interface StopFacts {
  readonly item_id: string
  readonly stop_cause: TaskStopCause | null
  readonly event_summary: string | null
  readonly event_at: string | null
  readonly run_status: StoredRunStatus | null
  readonly run_error_code: string | null
  readonly run_error: string | null
  readonly run_at: string | null
}

interface Stop {
  readonly kind: SpaceTaskStopKind
  readonly reason: string
}

const stopOf = (facts: StopFacts): Stop => {
  if (
    facts.event_summary !== null &&
    facts.event_at !== null &&
    (facts.run_at === null || facts.event_at >= facts.run_at)
  ) {
    return {
      kind: eventStopKind(facts.stop_cause),
      reason: inTaskWords(inArdenWords(facts.event_summary))
    }
  }
  switch (facts.run_status) {
    case STORED_RUN_STATUS.cancelled:
      return {
        kind: "cancelled",
        reason: "Its last run was stopped, and nothing is scheduled to run it again."
      }
    case STORED_RUN_STATUS.interrupted:
    case STORED_RUN_STATUS.error:
    case STORED_RUN_STATUS.failed:
      return facts.run_error_code === CHAT_RUN_ERROR_CODE.runInterrupted
        ? { kind: "restart", reason: "A restart cut its last run off, and nothing tried it again." }
        : {
            kind: "failed",
            reason: inTaskWords(
              `Its last run failed, and nothing tried it again: ${failureWords(facts.run_error, facts.run_error_code)}`
            )
          }
    case STORED_RUN_STATUS.pending:
    case STORED_RUN_STATUS.running:
    case STORED_RUN_STATUS.completed:
    case null:
    default:
      return {
        kind: "stalled",
        reason:
          "Its last run ended without finishing it, booking a next check or asking you, so nothing will run it again."
      }
  }
}

const eventStopKind = (cause: TaskStopCause | null): SpaceTaskStopKind => {
  switch (cause) {
    case TASK_STOP_CAUSE.runInterrupted:
      return "restart"
    case TASK_STOP_CAUSE.stalled:
      return "stalled"
    case TASK_STOP_CAUSE.requestInvalid:
    case TASK_STOP_CAUSE.providerUnavailable:
    case TASK_STOP_CAUSE.rateLimited:
    case TASK_STOP_CAUSE.failed:
    case null:
      return "failed"
  }
}

const readStopFacts = Effect.fn(function* (
  sql: SqlClient.SqlClient,
  itemIds: ReadonlyArray<string>
) {
  return yield* sql<StopFacts>`
    SELECT task.item_id,
      event.stop_cause, event.summary AS event_summary, event.created_at AS event_at,
      last_end.status AS run_status, last_end.error_code AS run_error_code,
      last_end.error AS run_error, last_end.started_at AS run_at
    FROM space_tasks AS task
    LEFT JOIN space_task_events AS event ON event.event_id = (
      SELECT stop.event_id FROM space_task_events AS stop
      WHERE stop.item_id = task.item_id
        AND stop.event_type IN ('failed', 'stalled', 'retry_scheduled', 'blocked')
      ORDER BY stop.event_id DESC LIMIT 1)
    LEFT JOIN (
      SELECT ends.item_id, ends.status, ends.error_code, ends.error, ends.started_at,
        ROW_NUMBER() OVER (PARTITION BY ends.item_id ORDER BY ends.started_at DESC) AS rank
      FROM (
        SELECT attempt.item_id, attempt.status, chat.error_code,
          COALESCE(chat.error_message, attempt.error) AS error, attempt.started_at
        FROM automation_runs AS attempt
        LEFT JOIN chat_runs AS chat ON chat.run_id = attempt.chat_run_id
        WHERE attempt.item_id IN ${sql.in(itemIds)} AND ${countsAsRun(sql, sql`attempt`)}
        UNION ALL
        SELECT owner.item_id, chat.status, chat.error_code, chat.error_message, chat.started_at
        FROM space_tasks AS owner
        JOIN chat_runs AS chat
          ON json_extract(chat.metadata_json, '$.run_context.task.item_id') = +owner.item_id
        WHERE owner.item_id IN ${sql.in(itemIds)}
      ) AS ends
    ) AS last_end ON last_end.item_id = task.item_id AND last_end.rank = 1
    WHERE task.item_id IN ${sql.in(itemIds)}
  `
})

export const readWorkState = Effect.fn(function* (
  sql: SqlClient.SqlClient,
  itemIds: ReadonlyArray<string>
) {
  if (itemIds.length === 0)
    return new Map<string, Pick<TaskRecord, "activity" | "hold" | "stop_reason" | "stop_kind">>()
  const rows = yield* sql<{
    readonly item_id: string
    readonly activity: SpaceTaskActivity
    readonly question_id: string | null
    readonly acknowledged_at: string | null
  }>`
    SELECT task.item_id, ${workActivitySql(sql, sql`task`)} AS activity, hold.question_id, hold.acknowledged_at
    FROM space_tasks AS task LEFT JOIN space_task_holds AS hold
      ON hold.item_id = task.item_id AND hold.task_generation = task.generation
        AND ${taskOpenSql("task")} AND task.blocked = 1
    WHERE task.item_id IN ${sql.in(itemIds)}
  `.pipe(Effect.mapError((cause) => workError("storage", "Could not read Task activity", cause)))
  const stopped = rows
    .filter((row) => row.activity === TASK_ACTIVITY.stopped)
    .map((row) => row.item_id)
  const facts =
    stopped.length === 0
      ? []
      : yield* readStopFacts(sql, stopped).pipe(
          Effect.mapError((cause) =>
            workError("storage", "Could not read why a Task stopped", cause)
          )
        )
  const stops = new Map(facts.map((row) => [row.item_id, stopOf(row)]))
  return new Map(
    rows.map((row) => [
      row.item_id,
      {
        activity: row.activity,
        hold:
          row.question_id !== null && row.acknowledged_at !== null
            ? { question_id: row.question_id, acknowledged_at: row.acknowledged_at }
            : null,
        stop_reason:
          row.activity === TASK_ACTIVITY.stopped ? (stops.get(row.item_id)?.reason ?? null) : null,
        stop_kind:
          row.activity === TASK_ACTIVITY.stopped ? (stops.get(row.item_id)?.kind ?? null) : null
      }
    ])
  )
})

const taskSourceKey = (source: TaskSourceRecord): string => {
  switch (source.kind) {
    case SOURCE_KIND.chat:
      return JSON.stringify([source.kind, source.session_id, source.turn_id, source.revision])
    case SOURCE_KIND.memory:
      return JSON.stringify([source.kind, source.page_ref, source.revision])
    case SOURCE_KIND.task:
      return JSON.stringify([source.kind, source.item_id, source.revision])
    case SOURCE_KIND.space:
      return JSON.stringify([source.kind, source.space_id, source.revision])
    case SOURCE_KIND.connection_item:
      return JSON.stringify([source.kind, source.item_id, source.revision])
  }
}

interface WorkSourceSql {
  readonly add: (options: {
    readonly itemId: string
    readonly sources: ReadonlyArray<TaskSourceRecord>
    readonly now: string
  }) => Effect.Effect<void, WorkStoreError>
  readonly read: (
    itemIds: readonly string[]
  ) => Effect.Effect<Map<string, TaskSourceRecord[]>, WorkStoreError>
}

export const makeWorkSourceSql = (sql: SqlClient.SqlClient): WorkSourceSql => {
  const add = Effect.fn("WorkSources.add")(function* (options: {
    readonly itemId: string
    readonly sources: ReadonlyArray<TaskSourceRecord>
    readonly now: string
  }) {
    const sources = yield* Schema.decodeUnknownEffect(Schema.Array(TaskSourceRecordSchema))(
      options.sources,
      { onExcessProperty: "error" }
    ).pipe(
      Effect.mapError(
        (cause) =>
          new WorkStoreError({
            reason: "invalid",
            message: "Invalid Task source",
            cause
          })
      )
    )
    for (const source of sources) {
      yield* sql`
        INSERT INTO space_task_sources (item_id, source_key, source, created_at)
        VALUES (${options.itemId}, ${taskSourceKey(source)}, ${JSON.stringify(source)}, ${options.now})
        ON CONFLICT(item_id, source_key) DO NOTHING
      `.pipe(
        Effect.mapError(
          (cause) =>
            new WorkStoreError({
              reason: "storage",
              message: "Could not capture Task source",
              cause
            })
        )
      )
    }
  })

  const read = Effect.fn("WorkSources.read")(function* (itemIds: ReadonlyArray<string>) {
    const result = new Map<string, Array<TaskSourceRecord>>()
    if (itemIds.length === 0) return result
    const rows = yield* sql<{ readonly item_id: string; readonly source: string }>`
      SELECT item_id, source FROM space_task_sources
      WHERE ${sql.in("item_id", itemIds)}
      ORDER BY created_at, source_key
    `.pipe(
      Effect.mapError(
        (cause) =>
          new WorkStoreError({
            reason: "storage",
            message: "Could not read Task sources",
            cause
          })
      )
    )
    for (const row of rows) {
      const source = yield* decodeJson(TaskSourceRecordSchema, row.source).pipe(
        Effect.mapError(
          (cause) =>
            new WorkStoreError({
              reason: "storage",
              message: "Stored Task source is corrupt",
              cause
            })
        )
      )
      const sources = result.get(row.item_id) ?? []
      sources.push(source)
      result.set(row.item_id, sources)
    }
    return result
  })

  return { add, read }
}

export const readTaskResults = Effect.fn("SqliteWorkStore.readTaskResults")(function* (
  sql: SqlClient.SqlClient,
  itemIds: ReadonlyArray<string>
) {
  if (itemIds.length === 0) return []
  const rows = yield* sql<{ readonly result: string }>`
    WITH selected AS (SELECT item_id FROM space_tasks WHERE item_id IN ${sql.in(itemIds)}),
    candidates AS (
      SELECT item.item_id, event.created_at, 1 AS priority,
        json_object('result_key', 'event:' || event.event_id, 'summary', event.result_summary, 'item_id', item.item_id, 'text', event.summary, 'created_at', event.created_at,
          'source', json_object('kind', 'event', 'event_id', event.event_id)) AS result
      FROM selected AS item JOIN space_task_events AS event ON event.event_id = (
        SELECT event_id FROM space_task_events WHERE item_id = item.item_id AND content_kind = 'result'
        ORDER BY created_at DESC, event_id DESC LIMIT 1
      )
      UNION ALL
      SELECT item.item_id, attempt.ended_at, 0,
        json_object('result_key', 'attempt:' || attempt.id, 'summary', NULL, 'item_id', item.item_id, 'text', attempt.result, 'created_at', attempt.ended_at,
          'source', json_object('kind', 'attempt', 'attempt_id', attempt.id, 'run_id', attempt.chat_run_id))
      FROM selected AS item JOIN automation_runs AS attempt ON attempt.id = (
        SELECT candidate.id FROM automation_runs AS candidate
        LEFT JOIN chat_runs AS run ON run.run_id = candidate.chat_run_id
        WHERE candidate.item_id = item.item_id AND ${countsAsRun(sql, sql`candidate`)}
          AND candidate.ended_at IS NOT NULL AND length(trim(candidate.result)) > 0
          AND NOT EXISTS (SELECT 1 FROM space_task_events AS completed
            WHERE completed.item_id = item.item_id AND completed.content_kind = 'result'
              AND completed.run_ref = candidate.chat_run_id)
          AND NOT COALESCE(run.status = 'completed' AND ${quietRunOutcome(sql, "run")}, 0)
          AND NOT EXISTS (SELECT 1 FROM tool_calls AS receipt
            WHERE receipt.run_id = candidate.chat_run_id
              AND receipt.tool_name IN ('space_task_update', 'task_update', 'task_wait')
              AND receipt.status = 'completed' AND json_extract(receipt.result_json, '$.is_error') = 0
              AND json_extract(receipt.arguments_json, '$.patch.completion_result') IS NULL
              -- A slim row (tool-result-storage.ts) keeps the head of its content and the
              -- whole content's length.
              AND (json_extract(receipt.result_json, '$.content') = candidate.result
                OR (json_extract(receipt.result_json, '$.stored_result.content_chars') = length(candidate.result)
                  AND substr(candidate.result, 1, length(json_extract(receipt.result_json, '$.content')))
                    = json_extract(receipt.result_json, '$.content'))))
        ORDER BY candidate.ended_at DESC, candidate.id DESC LIMIT 1
      )
    )
    SELECT json_set(latest.result, '$.unseen', json(CASE
      WHEN seen.result_key = json_extract(latest.result, '$.result_key') THEN 'false' ELSE 'true' END)) AS result
    FROM (
      SELECT item_id, result, ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY created_at DESC, priority DESC) AS position
      FROM candidates
    ) AS latest LEFT JOIN space_task_result_reads AS seen ON seen.item_id = latest.item_id
    WHERE latest.position = 1
  `.pipe(Effect.mapError((cause) => workError("storage", "Could not read Task results", cause)))
  return yield* Effect.forEach(rows, (row) =>
    decodeJson(TaskResultRecordSchema, row.result).pipe(
      Effect.mapError((cause) => workError("storage", "Stored Task result is corrupt", cause))
    )
  )
})

const taskRevisionRef = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment,
  version: Statement.Fragment
) => sql`CASE WHEN ${version} IS NULL THEN NULL ELSE ${itemId} || ':' || ${version} END`

export const assertCurrentTaskRevision = Effect.fn("WorkHistory.assertCurrentTaskRevision")(
  function* (sql: SqlClient.SqlClient, itemId: string, revision: string | null) {
    const rows = yield* sql`SELECT 1 FROM space_tasks AS task WHERE task.item_id = ${itemId}
    AND task.item_id || ':' || COALESCE(
      (SELECT MAX(version) FROM space_task_revisions WHERE item_id = task.item_id), 0
    ) = ${revision}`
    if (rows.length === 0)
      return yield* workError("conflict", "Task evidence changed; read the Task again")
  }
)

export interface WorkItemRow {
  readonly history_revision: string | null
  readonly item_id: string
  readonly space_id: string | null
  readonly home_session_id: string | null
  readonly stable_key: string
  readonly text: string
  readonly body: string | null
  readonly status: string
  readonly owner: string
  readonly runs_in: string
  readonly token_budget: number | null
  readonly blocked: number
  readonly waiting_on: string | null
  readonly due_at: string | null
  readonly next_attempt_at: string | null
  readonly created_at: string
  readonly updated_at: string
  readonly completed_at: string | null
  readonly created_by: string | null
  readonly seq: number | null
  readonly block_count: number
  readonly capture: string
  readonly contract_json: string
  readonly state_json: string | null
}

const WORK_ITEM_COLUMNS: ReadonlyArray<
  Exclude<keyof WorkItemRow, "history_revision" | "contract_json" | "state_json">
> = [
  "item_id",
  "space_id",
  "home_session_id",
  "stable_key",
  "text",
  "body",
  "status",
  "owner",
  "runs_in",
  "token_budget",
  "blocked",
  "waiting_on",
  "due_at",
  "next_attempt_at",
  "created_at",
  "updated_at",
  "completed_at",
  "created_by",
  "seq",
  "block_count",
  "capture"
]

export const workItemColumns = (sql: SqlClient.SqlClient, alias?: string): Statement.Fragment => {
  const itemId = sql.literal(`${alias ?? "space_tasks"}.item_id`)
  return sql`${sql.literal(
    WORK_ITEM_COLUMNS.map((column) => (alias === undefined ? column : `${alias}.${column}`)).join(
      ", "
    )
  )}, ${taskRevisionRef(
    sql,
    itemId,
    sql`(SELECT MAX(version) FROM space_task_revisions WHERE item_id = ${itemId})`
  )} AS history_revision, ${contractLinesSql(sql, itemId)} AS contract_json, ${sql.literal(
    alias === undefined ? "continuation_context" : `${alias}.continuation_context`
  )} AS state_json`
}

const contractLinesSql = (sql: SqlClient.SqlClient, itemId: Statement.Fragment) =>
  sql`(SELECT json_group_array(json(CASE line.kind
      WHEN 'rule' THEN json_object('line_id', line.line_id, 'kind', line.kind, 'text', line.text)
      WHEN 'criterion' THEN json_object('line_id', line.line_id, 'kind', line.kind,
        'text', line.text, 'met', json(json_extract(line.evidence_json, '$[#-1]')))
      ELSE json_object('line_id', line.line_id, 'kind', line.kind, 'text', line.text,
        'rejected', line.rejected) END))
    FROM (SELECT line_id, kind, text, rejected, evidence_json FROM task_contract_lines
      WHERE item_id = ${itemId} AND retired_at IS NULL ORDER BY line_id) AS line)`

const ContractJsonSchema = Schema.fromJsonString(Schema.Array(Schema.Unknown))

export const decodeWorkItem = Effect.fn("SqliteWorkStore.decodeWorkItem")(function* (
  row: WorkItemRow,
  sources: ReadonlyArray<TaskSourceRecord>,
  state: Pick<TaskRecord, "activity" | "hold" | "stop_reason" | "stop_kind"> = {
    activity: "idle",
    hold: null,
    stop_reason: null,
    stop_kind: null
  }
) {
  const { contract_json: contractJson, state_json: stateJson, ...fields } = row
  const record = yield* readTaskState(stateJson)
  const stateRecord =
    record === undefined
      ? null
      : {
          done: record.done,
          in_progress: record.in_progress,
          decided: record.decided,
          rejected: record.rejected,
          next: record.next,
          written_at: record.written_at
        }
  return yield* Schema.decodeUnknownEffect(TaskRecordSchema)({
    ...fields,
    contract: yield* Schema.decodeUnknownEffect(ContractJsonSchema)(contractJson).pipe(
      Effect.mapError(
        (cause) =>
          new WorkStoreError({
            reason: "storage",
            message: "Stored Task contract is corrupt",
            cause
          })
      )
    ),
    state: stateRecord,
    sources,
    ...state,
    capture: yield* decodeJson(SpaceTaskCaptureSchema, row.capture).pipe(
      Effect.mapError(
        (cause) =>
          new WorkStoreError({
            reason: "storage",
            message: "Stored Task capture is corrupt",
            cause
          })
      )
    ),
    blocked: yield* Schema.decodeUnknownEffect(Schema.Literals([0, 1] as const))(row.blocked).pipe(
      Effect.map((value) => value === 1),
      Effect.mapError(
        (cause) =>
          new WorkStoreError({
            reason: "storage",
            message: "Stored work item blocked flag must be 0 or 1",
            cause
          })
      )
    )
  }).pipe(
    Effect.mapError(
      (cause) =>
        new WorkStoreError({
          reason: "storage",
          message: "Stored Space work item is corrupt",
          cause
        })
    )
  )
})
