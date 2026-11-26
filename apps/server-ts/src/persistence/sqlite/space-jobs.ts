import { Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import { enqueue, type QueueWriter } from "./automation-enqueue.js"

import { taskJobId } from "../space-job-id.js"
import { hasPendingTaskApproval, hasPendingTaskQuestion } from "./task-question-state.js"
import { haltWork } from "./automation-halt.js"
import { nextId } from "./deps.js"
import { insertSession } from "./session-insert.js"
import { readJobTask } from "./space-job-rows.js"
import { endExternalWaitAtCheck, failTaskItem, keepTaskMoving } from "./task-next-move.js"
import { automationRecoveryAuthority, makeSpaceJobRecovery } from "./space-job-recovery.js"
import { taskIsLive, taskMayWake, taskMayWakeSql, taskStands, taskStandsSql } from "./task-wake.js"
import {
  type EventWake,
  type JobState,
  type SpaceJobSql,
  type TaskWaker,
  type WakeCause,
  internalRef
} from "./space-job-types.js"
import { makeWakeCauses } from "./space-job-wake.js"

export const makeSpaceJobSql = (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"]
): SpaceJobSql => {
  const writer: QueueWriter = { sql, sessionEvents }
  const { taskWakeCause } = makeWakeCauses(sql)
  const stopWork = Effect.fn("SpaceJobSql.stopWork")(function* (
    automationId: string,
    settlingRunId?: string
  ) {
    const pending = yield* sql`SELECT 1
      WHERE EXISTS (SELECT 1 FROM automation_event_queue AS queue WHERE queue.task_id = ${automationId})
        OR ${automationId} IN (${automationRecoveryAuthority(sql)})`
    if (pending.length === 0) return
    yield* haltWork({ sql, sessionEvents, automationId, halt: "stop", settlingRunId })
  })
  const ensureSession = Effect.fn("SpaceJobSql.ensureSession")(function* (
    automationId: string,
    spaceId: string | null,
    name: string,
    now: string
  ) {
    const existing = yield* sql<{ readonly session_id: string }>`
      SELECT session_id
      FROM sessions
      WHERE origin_automation_id = ${automationId}
        AND session_type = 'channel'
        AND archived_at IS NULL
      ORDER BY started_at, session_id
      LIMIT 1
    `
    if (existing[0] !== undefined) return existing[0].session_id

    const sessionId = yield* nextId
    yield* insertSession({
      sql,
      session: {
        type: "channel",
        sessionId,
        publicRef: internalRef(`${automationId}:${sessionId}`),
        startedAt: now,
        name,
        metadata: "{}",
        spaceId,
        chatModel: null,
        originAutomationId: automationId
      },
      lifecycle: { kind: "silent", reason: "worker_channel" }
    })
    return sessionId
  })

  const stopTask = (itemId: string, settlingRunId?: string) =>
    stopWork(taskJobId(itemId), settlingRunId)

  const stopSpaceTasks = Effect.fn("SpaceJobSql.stopSpaceTasks")(function* (spaceId: string) {
    const tasks = yield* sql<{ readonly item_id: string }>`
      SELECT item_id FROM space_tasks WHERE space_id = ${spaceId}`
    for (const task of tasks) yield* stopTask(task.item_id)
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
    yield* ensureSession(id, task.space_id, task.text, now)
    return {
      automationId: id,
      enabled: taskStands(task),
      purpose: "task_execution"
    } satisfies JobState
  })

  const queue = Effect.fn("SpaceJobSql.queue")(function* (
    state: JobState,
    cause: WakeCause,
    wake: Omit<EventWake, "source" | "produced_by" | "chain_depth">,
    options: {
      readonly triggerContext?: string
      readonly personChangeAt?: string
      readonly dueAt?: number
      readonly once?: string
    } = {}
  ) {
    return yield* enqueue(writer, {
      automationId: state.automationId,
      source: "wake",
      key: state.automationId,
      context: {
        scheduled_for: null,
        automation_run_id: null,
        trigger_context_snapshot: { source: "event", ...wake, ...cause } satisfies EventWake,
        ...(options.triggerContext === undefined
          ? {}
          : { trigger_context: options.triggerContext }),
        ...(options.personChangeAt === undefined
          ? {}
          : { person_change_at: options.personChangeAt })
      },
      pending: "merge",
      ...(options.dueAt === undefined ? {} : { dueAt: options.dueAt }),
      ...(options.once === undefined ? {} : { once: options.once })
    })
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
    const blocked = yield* sql<{ readonly present: number }>`SELECT ${waiting} AS present`
    if (blocked[0]?.present === 1) return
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
      fromPerson ? { personChangeAt: now } : {}
    )
  })

  const materializeDue = Effect.fn("SpaceJobSql.materializeDue")(function* (now: string) {
    const waiting = yield* sql<{ readonly item_id: string }>`
      SELECT item.item_id FROM space_tasks AS item
      WHERE item.blocked = 1 AND item.waiting_on = 'external'
        AND ${taskStandsSql(sql, "item")}
        AND NOT ${hasPendingTaskQuestion(sql, sql`item.item_id`)}
        AND item.next_attempt_at IS NOT NULL
        AND item.next_attempt_at <= ${now}
      ORDER BY item.next_attempt_at, item.item_id
      LIMIT 100
    `
    for (const row of waiting) yield* endExternalWaitAtCheck(writer, row.item_id, now)
    const due = yield* sql<{ readonly item_id: string; readonly next_attempt_at: string }>`
      SELECT item.item_id, item.next_attempt_at
      FROM space_tasks AS item
      WHERE ${taskMayWakeSql(sql, "item")}
        AND NOT ${hasPendingTaskQuestion(sql, sql`item.item_id`)}
        AND item.next_attempt_at IS NOT NULL
        AND item.next_attempt_at <= ${now}
      ORDER BY item.next_attempt_at, item.item_id
      LIMIT 100
    `
    for (const row of due) {
      const state = yield* syncTask(row.item_id, now)
      if (state === null) continue
      yield* queue(state, yield* taskWakeCause(row.item_id, { kind: "continuation" }), {
        queued_at: now,
        event_type: "task.due",
        event_key: row.item_id,
        context: { item_id: row.item_id, scheduled_for: row.next_attempt_at }
      })
      yield* sql`
        UPDATE space_tasks SET next_attempt_at = NULL
        WHERE item_id = ${row.item_id}
      `
    }
  })

  const reconcile = makeSpaceJobRecovery({
    sql,
    syncTask,
    queueTaskWake,
    materializeDue
  })

  const failTask = Effect.fn("SpaceJobSql.failTask")(function* (
    itemId: string,
    error: string | null,
    now: string,
    chatRunId: string | null
  ) {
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

  const keepMoving = Effect.fn("SpaceJobSql.keepMoving")(function* (
    itemId: string,
    chatRunId: string,
    now: string
  ) {
    yield* keepTaskMoving(writer, { itemId, chatRunId, now })
  })

  return {
    reconcile,
    materializeDue,
    stopSpaceTasks,
    queueTaskWake,
    stopTask,
    keepMoving,
    failTask
  }
}
