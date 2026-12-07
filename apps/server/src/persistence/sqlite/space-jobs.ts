import type { SqlClient } from "effect/unstable/sql"
import { DateTime, Effect } from "effect"

import type { SessionLifecycleEvents } from "../sessions/events.js"
import { SpaceId, taskJobId } from "../space-job-id.js"
import {
  TASK_SPEAKS_IN,
  type TaskWorkerSnapshot,
  type TaskWorkerSource
} from "../automations/job-prompt.js"
import { connectionItemRef } from "../connections/item-ref.js"
import { connectionItemUrl } from "../connections/item-url.js"
import { itemDetailOf } from "./connection-items.js"
import { activeRunStatusList, terminalRunStatusList } from "./status-sets.js"
import { countsAsRun } from "./automation-rows.js"
import {
  endExternalWaitAtCheck,
  failTaskItem,
  hasPendingTaskApproval,
  hasPendingTaskQuestion,
  keepTaskMoving,
  stallStreakSql
} from "./task-next-move.js"
import { enqueue, type QueueWriter } from "./automation-enqueue.js"
import { friendlySessionRef } from "../public-ref.js"
import { taskFileRef } from "../work/store.js"
import { haltWork } from "./automation-authority.js"
import { insertSession } from "./session-rows.js"
import { nextId, type Writer } from "./deps.js"
import { readRunCause, taskWakeDepth } from "./run-cause.js"
import { readTaskContract } from "./task-contract.js"
import { readTaskState, type TaskStateView } from "../work/task-state.js"
import {
  taskIsLive,
  taskMayWake,
  taskMayWakeSql,
  taskStands,
  taskStandsSql
} from "./work-records.js"
import { taskOpenSql } from "./task-status-sql.js"
import {
  type EventWake,
  internalRef,
  type JobState,
  NO_RUN,
  readJobTask,
  type SpaceJobSql,
  TASK_WAKER,
  type TaskWaker,
  type WakeCause,
  woken
} from "./space-row.js"
import { type SessionStore, SessionStoreError } from "../sessions/store.js"

export const ensureSpaceConversationInTransaction = Effect.fn(
  "SpaceConversation.ensureInTransaction"
)(function* ({
  sql,
  sessionEvents,
  spaceId: rawSpaceId
}: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: SessionLifecycleEvents["Service"]
  readonly spaceId: string
}) {
  const [space] = yield* sql<{ readonly space_id: string; readonly name: string }>`
    SELECT space_id, name FROM spaces WHERE space_id = ${rawSpaceId} AND archived_at IS NULL`
  if (space === undefined)
    return yield* new SessionStoreError({
      operation: "create",
      reason: "not_found",
      message: "Space not found"
    })
  const spaceId = SpaceId.make(space.space_id)
  const [existing] = yield* sql<{ readonly session_id: string }>`
    SELECT session_id FROM space_conversations WHERE space_id = ${spaceId}`
  if (existing !== undefined) return existing.session_id
  const sessionId = yield* nextId
  yield* insertSession({
    sql,
    session: {
      type: "chat",
      sessionId,
      publicRef: friendlySessionRef(sessionId),
      startedAt: DateTime.formatIso(yield* DateTime.now),
      name: space.name,
      metadata: "{}",
      spaceId,
      chatModel: null,
      originAutomationId: null,
      parent: null
    },
    lifecycle: {
      kind: "announce",
      events: sessionEvents,
      complete: sql`INSERT INTO space_conversations (space_id, session_id)
        VALUES (${spaceId}, ${sessionId})`
    }
  })
  return sessionId
})

export const makeEnsureSpaceConversation = ({
  writer,
  sessionEvents
}: {
  readonly writer: Writer
  readonly sessionEvents: SessionLifecycleEvents["Service"]
}): SessionStore["Service"]["ensureSpaceConversation"] =>
  Effect.fn("SpaceConversation.ensure")(
    function* (spaceId: string) {
      return yield* writer.transact(
        ensureSpaceConversationInTransaction({ sql: writer.sql, sessionEvents, spaceId })
      )
    },
    Effect.mapError((cause) =>
      cause instanceof SessionStoreError
        ? cause
        : new SessionStoreError({
            operation: "create",
            reason: "storage",
            message: "Could not create the Space conversation",
            cause
          })
    )
  )

export const assertIndependentConversation = Effect.fn("SpaceConversation.assertIndependent")(
  function* ({
    sql,
    sessionId,
    operation
  }: {
    readonly sql: SqlClient.SqlClient
    readonly sessionId: string
    readonly operation: "move" | "archive"
  }) {
    const binding =
      yield* sql`SELECT space_id FROM space_conversations WHERE session_id = ${sessionId}`
    if (binding.length > 0)
      return yield* new SessionStoreError({
        operation,
        reason: "conflict",
        sessionId,
        message: "The Space conversation stays with its Space; manage the Space instead"
      })
  }
)

const readStateView = Effect.fn("SpaceJobSql.taskStateView")(function* (
  sql: SqlClient.SqlClient,
  itemId: string,
  stored: string | null
) {
  const record = yield* readTaskState(stored)
  if (record === undefined) return undefined
  const writer =
    record.run_id === null
      ? []
      : yield* sql<{ readonly public_ref: string }>`
          SELECT session.public_ref FROM chat_runs AS run
          JOIN sessions AS session ON session.session_id = run.session_id
          WHERE run.run_id = ${record.run_id}`
  const [later] = yield* sql<{ readonly wakes: number }>`
    SELECT COUNT(*) AS wakes FROM chat_runs AS run
    JOIN sessions AS session ON session.session_id = run.session_id
    WHERE json_extract(run.metadata_json, '$.run_context.task.item_id') = ${itemId}
      AND session.session_type <> 'agent' AND run.status IN ${terminalRunStatusList}
      AND julianday(run.started_at) > julianday(${record.written_at})`
  return {
    record,
    sessionRef: writer[0]?.public_ref,
    laterWakes: later?.wakes ?? 0
  } satisfies TaskStateView
})

export const readTaskWorkerContext = Effect.fn("SpaceJobSql.taskWorkerContext")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const task = yield* readJobTask(sql, itemId)
  if (task === null) return undefined
  const recent = yield* sql<{
    readonly author: string
    readonly body: string
    readonly created_at: string
  }>`SELECT author, body, created_at FROM space_task_comments
    WHERE item_id = ${itemId} ORDER BY created_at DESC, comment_id DESC LIMIT 20`
  const historyRows = yield* sql<{ readonly created_at: string; readonly summary: string }>`
    SELECT created_at, summary FROM space_task_events
    WHERE item_id = ${itemId} AND summary IS NOT NULL AND summary <> ''
      AND event_type <> 'scheduled' ORDER BY event_id DESC LIMIT 5`
  const [stalls] = yield* sql<{ readonly stalls: number }>`
    SELECT ${stallStreakSql(sql, itemId)} AS stalls`
  const saved = yield* sql<{
    readonly attachment_id: number
    readonly name: string
    readonly created_at: string
  }>`SELECT attachment_id, name, created_at FROM space_task_attachments
    WHERE item_id = ${itemId} ORDER BY attachment_id DESC LIMIT 10`
  const sourceRows = yield* sql<{
    readonly connection_item_id: string
    readonly source: string | null
    readonly thread_key: string | null
    readonly title: string | null
    readonly sender: string | null
    readonly received_at: string | null
    readonly snippet: string | null
    readonly detail: string | null
  }>`SELECT json_extract(src.source, '$.item_id') AS connection_item_id,
      ci.source, ci.thread_key, ci.title, ci.sender, ci.received_at, ci.snippet, ci.detail
    FROM space_task_sources AS src
    LEFT JOIN connection_items AS ci
      ON ci.item_id = json_extract(src.source, '$.item_id')
    WHERE src.item_id = ${itemId}
      AND json_extract(src.source, '$.kind') = 'connection_item'
    ORDER BY src.created_at, src.source_key LIMIT 10`
  const sources: ReadonlyArray<TaskWorkerSource> = sourceRows.map((row) =>
    row.source !== null && row.title !== null && row.received_at !== null
      ? {
          kind: "connection_item",
          available: true,
          itemRef: connectionItemRef(row.title, row.connection_item_id),
          source: row.source,
          title: row.title,
          sender: row.sender ?? undefined,
          receivedAt: row.received_at,
          snippet: row.snippet ?? "",
          url: connectionItemUrl({
            source: row.source,
            threadKey: row.thread_key,
            detail: itemDetailOf(row.detail)
          })
        }
      : {
          kind: "connection_item",
          available: false,
          itemRef: connectionItemRef("item", row.connection_item_id)
        }
  )
  const [question] = yield* sql<{ readonly prompt: string | null; readonly created_at: string }>`
    SELECT json_extract(question.content, '$.prompt') AS prompt, question.created_at
    FROM run_questions AS question
    JOIN chat_runs AS owner ON owner.run_id = question.run_id
    JOIN space_tasks AS item ON item.item_id = json_extract(owner.metadata_json, '$.run_context.task.item_id')
    WHERE item.item_id = ${itemId}
      AND json_extract(owner.metadata_json, '$.run_context.task.item_id') = +${itemId}
      AND item.generation = json_extract(owner.metadata_json, '$.run_context.task.generation')
      AND question.resolution IS NULL AND question.closed_at IS NULL
    ORDER BY question.created_at DESC LIMIT 1`
  return {
    itemId: task.item_id,
    stableKey: task.stable_key,
    taskRef: task.task_ref,
    text: task.text,
    body: task.body ?? undefined,
    state: yield* readStateView(sql, itemId, task.continuation_context),
    dueAt: task.due_at ?? undefined,
    nextAttemptAt: task.next_attempt_at ?? undefined,
    blockReason: task.blocked === 1 ? (task.block_reason ?? undefined) : undefined,
    status: task.status,
    owner: task.owner,
    workMode: task.work_mode,
    blocked: task.blocked === 1,
    waitingOn: task.waiting_on ?? undefined,
    updatedAt: task.updated_at,
    space:
      task.space_id === null || task.space_name === null
        ? undefined
        : {
            spaceId: task.space_id,
            spaceRef: task.space_ref,
            spaceName: task.space_name,
            spaceInstructions: task.space_instructions ?? undefined,
            pagePath: task.page_path ?? undefined
          },
    speaksIn:
      task.space_id === null || task.speaks_in_space_chat !== 1
        ? TASK_SPEAKS_IN.chat
        : TASK_SPEAKS_IN.space,
    history: historyRows
      .toReversed()
      .map((line) => ({ at: line.created_at, summary: line.summary })),
    comments: recent.map((c) => ({ author: c.author, body: c.body, createdAt: c.created_at })),
    saved: saved.map((f) => ({
      ref: taskFileRef(f),
      name: f.name,
      createdAt: f.created_at
    })),
    sources,
    stalledRuns: stalls?.stalls ?? 0,
    openQuestion:
      question?.prompt == null
        ? undefined
        : { prompt: question.prompt, askedAt: question.created_at },
    contract: yield* readTaskContract(sql, itemId)
  } satisfies TaskWorkerSnapshot
})

export const readRunTaskContext = Effect.fn("SpaceJobSql.runTaskContext")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const [row] = yield* sql<{ readonly item_id: string }>`SELECT task.item_id FROM chat_runs AS run
    JOIN space_tasks AS task ON task.item_id = json_extract(run.metadata_json, '$.run_context.task.item_id')
      AND task.generation = json_extract(run.metadata_json, '$.run_context.task.generation')
    WHERE run.run_id = ${runId} AND ${taskOpenSql("task")}`
  return row === undefined ? undefined : yield* readTaskWorkerContext(sql, row.item_id)
})

const CHUNK_SIZE = 50

export interface SpaceJobRecoveryCursor {
  readonly stage: "tasks" | "unstarted" | "due"
  readonly after: string | undefined
}

const automationRecoveryAuthority = (sql: SqlClient.SqlClient) => sql`
  SELECT COALESCE(json_extract(metadata_json, '$.run_policy.automation_id'),
    json_extract(metadata_json, '$.automation.task_id')) AS automation_id
  FROM chat_runs INDEXED BY idx_chat_runs_active WHERE status IN ${activeRunStatusList}
  UNION
  SELECT COALESCE(json_extract(run.metadata_json, '$.run_policy.automation_id'),
    json_extract(run.metadata_json, '$.automation.task_id')) AS automation_id
  FROM run_questions AS question CROSS JOIN chat_runs AS run ON run.run_id = question.run_id
  WHERE question.resolution IS NULL AND question.closed_at IS NULL
  UNION
  SELECT task_id AS automation_id FROM automation_runs WHERE status = 'running'`

export const makeSpaceJobSql = (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"]
): SpaceJobSql => {
  const writer: QueueWriter = { sql, sessionEvents }

  const taskWakeCause = Effect.fn("SpaceJobSql.taskWakeCause")(function* (
    itemId: string,
    by: TaskWaker
  ) {
    if (by.kind === TASK_WAKER.owner) return NO_RUN
    if (by.kind === TASK_WAKER.run) {
      if (by.runId === undefined) return NO_RUN
      const cause = yield* readRunCause(sql, by.runId)
      return woken(cause.produced_by, cause.chain_depth)
    }
    const [task] = yield* sql<{ readonly chain_depth: number }>`
      SELECT ${taskWakeDepth(sql, sql`${itemId}`)} AS chain_depth`
    return woken(null, task?.chain_depth ?? 0)
  })

  const stopTask = Effect.fn("SpaceJobSql.stopWork")(function* (
    itemId: string,
    settlingRunId?: string
  ) {
    const automationId = taskJobId(itemId)
    const pending = yield* sql`SELECT 1
      WHERE EXISTS (SELECT 1 FROM automation_event_queue AS queue WHERE queue.task_id = ${automationId})
        OR ${automationId} IN (${automationRecoveryAuthority(sql)})`
    if (pending.length === 0) return
    yield* haltWork({ sql, sessionEvents, automationId, halt: "stop", settlingRunId })
  })

  const syncTask = Effect.fn("SpaceJobSql.syncTask")(function* (itemId: string, now: string) {
    const task = yield* readJobTask(sql, itemId)
    const id = taskJobId(itemId)
    if (task === null || !taskIsLive(task) || task.space_archived_at !== null) {
      yield* stopTask(itemId)
      return null
    }
    yield* sql`UPDATE sessions SET name = ${task.text}
      WHERE origin_automation_id = ${id} AND session_type = 'channel' AND name IS NOT ${task.text}`
    const [existing] = yield* sql<{ readonly session_id: string }>`
      SELECT session_id FROM sessions
      WHERE origin_automation_id = ${id} AND session_type = 'channel' AND archived_at IS NULL
      ORDER BY started_at, session_id LIMIT 1`
    if (existing === undefined) {
      const sessionId = yield* nextId
      yield* insertSession({
        sql,
        session: {
          type: "channel",
          sessionId,
          publicRef: internalRef(`${id}:${sessionId}`),
          startedAt: now,
          name: task.text,
          metadata: "{}",
          spaceId: task.space_id,
          chatModel: null,
          originAutomationId: id
        },
        lifecycle: { kind: "silent", reason: "worker_channel" }
      })
    }
    return {
      automationId: id,
      enabled: taskStands(task),
      purpose: "task_execution"
    } satisfies JobState
  })

  const queue = (
    state: JobState,
    cause: WakeCause,
    wake: Omit<EventWake, "source" | "produced_by" | "chain_depth">,
    personChangeAt?: string
  ) =>
    enqueue(writer, {
      automationId: state.automationId,
      source: "wake",
      key: state.automationId,
      context: {
        scheduled_for: null,
        automation_run_id: null,
        trigger_context_snapshot: { source: "event", ...wake, ...cause } satisfies EventWake,
        ...(personChangeAt === undefined ? {} : { person_change_at: personChangeAt })
      },
      pending: "merge"
    })

  const queueTaskWake = Effect.fn("SpaceJobSql.queueTaskWake")(function* (
    itemId: string,
    now: string,
    by: TaskWaker,
    fromPerson = false
  ) {
    const task = yield* readJobTask(sql, itemId)
    if (
      task === null ||
      !taskMayWake(task) ||
      (!fromPerson && task.next_attempt_at !== null && task.next_attempt_at > now)
    )
      return
    const waiting = fromPerson
      ? hasPendingTaskApproval(sql, sql`${task.item_id}`)
      : hasPendingTaskQuestion(sql, sql`${task.item_id}`)
    const [blocked] = yield* sql<{ readonly present: number }>`SELECT ${waiting} AS present`
    if (blocked?.present === 1) return
    const state = yield* syncTask(task.item_id, now)
    if (state === null) return
    yield* queue(
      state,
      yield* taskWakeCause(task.item_id, by),
      {
        queued_at: now,
        event_type: "task.wake",
        event_key: task.item_id,
        context: { space_id: task.space_id, item_id: task.item_id }
      },
      fromPerson ? now : undefined
    )
  })

  const materializeDue = Effect.fn("SpaceJobSql.materializeDue")(function* (now: string) {
    const waiting = yield* sql<{ readonly item_id: string }>`
      SELECT item.item_id FROM space_tasks AS item
      WHERE item.blocked = 1 AND item.waiting_on = 'external' AND ${taskStandsSql(sql, "item")}
        AND NOT ${hasPendingTaskQuestion(sql, sql`item.item_id`)}
        AND item.next_attempt_at IS NOT NULL AND item.next_attempt_at <= ${now}
      ORDER BY item.next_attempt_at, item.item_id LIMIT 100`
    for (const row of waiting) yield* endExternalWaitAtCheck(writer, row.item_id, now)
    const due = yield* sql<{ readonly item_id: string; readonly next_attempt_at: string }>`
      SELECT item.item_id, item.next_attempt_at FROM space_tasks AS item
      WHERE ${taskMayWakeSql(sql, "item")}
        AND NOT ${hasPendingTaskQuestion(sql, sql`item.item_id`)}
        AND item.next_attempt_at IS NOT NULL AND item.next_attempt_at <= ${now}
      ORDER BY item.next_attempt_at, item.item_id LIMIT 100`
    for (const row of due) {
      const state = yield* syncTask(row.item_id, now)
      if (state === null) continue
      yield* queue(state, yield* taskWakeCause(row.item_id, { kind: "continuation" }), {
        queued_at: now,
        event_type: "task.due",
        event_key: row.item_id,
        context: { item_id: row.item_id, scheduled_for: row.next_attempt_at }
      })
      yield* sql`UPDATE space_tasks SET next_attempt_at = NULL WHERE item_id = ${row.item_id}`
    }
  })

  const reconcile: SpaceJobSql["reconcile"] = Effect.fn("SpaceJobSql.reconcileChunk")(
    function* (now, cursor) {
      const { stage, after } = cursor ?? { stage: "tasks" as const, after: undefined }
      if (stage === "due") {
        yield* materializeDue(now)
        return undefined
      }
      const rows =
        stage === "tasks"
          ? yield* sql<{ readonly item_id: string }>`
            WITH authority AS MATERIALIZED (${automationRecoveryAuthority(sql)})
            SELECT item.item_id FROM space_tasks AS item
            LEFT JOIN authority ON authority.automation_id = 'task:' || item.item_id
            WHERE ${after === undefined ? sql`1` : sql`item.item_id > ${after}`}
              AND (authority.automation_id IS NOT NULL
                OR EXISTS (SELECT 1 FROM automation_event_queue AS queue
                  WHERE queue.task_id = 'task:' || item.item_id))
            ORDER BY item.item_id LIMIT ${CHUNK_SIZE}`
          : yield* sql<{ readonly item_id: string }>`
            SELECT item.item_id FROM space_tasks AS item
            WHERE ${taskMayWakeSql(sql, "item")}
              AND ${after === undefined ? sql`1` : sql`item.item_id > ${after}`}
              AND (item.next_attempt_at IS NULL OR item.next_attempt_at <= ${now})
              AND NOT EXISTS (SELECT 1 FROM automation_runs AS attempt
                WHERE attempt.item_id = item.item_id AND ${countsAsRun(sql, sql`attempt`)})
              AND NOT EXISTS (SELECT 1 FROM automation_runs AS attempt
                WHERE attempt.task_id = 'task:' || item.item_id AND ${countsAsRun(sql, sql`attempt`)})
              AND NOT EXISTS (SELECT 1 FROM automation_event_queue AS pending
                WHERE pending.task_id = 'task:' || item.item_id)
            ORDER BY item.item_id LIMIT ${CHUNK_SIZE}`
      for (const row of rows) {
        if (stage === "tasks") yield* syncTask(row.item_id, now)
        else yield* queueTaskWake(row.item_id, now, { kind: TASK_WAKER.continuation })
      }
      const next = rows.at(-1)?.item_id
      if (next !== undefined) return { stage, after: next }
      return { stage: stage === "tasks" ? "unstarted" : "due", after: undefined }
    }
  )

  return {
    reconcile,
    materializeDue,
    stopSpaceTasks: Effect.fn("SpaceJobSql.stopSpaceTasks")(function* (spaceId) {
      const tasks = yield* sql<{ readonly item_id: string }>`
        SELECT item_id FROM space_tasks WHERE space_id = ${spaceId}`
      for (const task of tasks) yield* stopTask(task.item_id)
    }),
    queueTaskWake,
    stopTask,
    keepMoving: (itemId, chatRunId, now) => keepTaskMoving(writer, { itemId, chatRunId, now }),
    failTask: Effect.fn("SpaceJobSql.failTask")(function* (itemId, error, now, chatRunId) {
      const codes =
        chatRunId === null
          ? []
          : yield* sql<{ readonly error_code: string | null }>`
              SELECT error_code FROM chat_runs WHERE run_id = ${chatRunId}`
      yield* failTaskItem(writer, {
        itemId,
        error,
        errorCode: codes[0]?.error_code ?? null,
        chatRunId,
        now
      })
    })
  }
}
