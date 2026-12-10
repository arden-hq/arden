import type { Row } from "effect/unstable/sql/SqlConnection"
import {
  SPACE_TASK_RUNS_IN,
  type SpaceTaskEventType,
  type SpaceWorkPageOptions
} from "@arden-hq/protocol/spaces/work"
import type { SqlClient, Statement } from "effect/unstable/sql"
import type { TodoListItem } from "@arden-hq/protocol"
import {
  CHAT_RUN_ERROR_CODE,
  inTaskWords,
  providerSentence,
  RUN_FAILURE_TEXT,
  runFailureText,
  TRANSIENT_RUN_ERROR_CODES,
  type TransientRunErrorCode
} from "@arden-hq/protocol/chat"
import { Effect, Schema } from "effect"
import { TodoListItemSchema } from "@arden-hq/protocol/effect/common"
import { WorkTaskKeySchema } from "@arden-hq/protocol/effect/spaces/work"

import type { QueueWriter } from "./automation-enqueue.js"
import type { SessionLifecycleEvents } from "../sessions/events.js"
import type { TaskRecord, WorkPageRecord } from "../work/task-record.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { STORED_RUN_STATUS } from "./status-sets.js"
import { awaitingApproval } from "./run-wait.js"
import { countsAsRun } from "./automation-rows.js"
import { decodeJson } from "./json.js"
import { inArdenWords } from "../restart-notice.js"
import { iso } from "../../runtime/clock.js"
import {
  itemPage,
  TASK_ADDRESS,
  TASK_SCOPE,
  type TaskAddress,
  type TaskScope,
  WorkStoreError
} from "../work/store.js"
import {
  ladderStepMs,
  STUCK_AFTER_WAKES,
  TASK_RETRY_LADDER_MS,
  TASK_STILL_LADDER_MS
} from "../automations/retry-ladders.js"
import { originalRequest, taskWords } from "../todos/items.js"
import { outcomeSql } from "./automation-run-outcome.js"
import { ownerWordsSql } from "./turns.js"
import { readJobTask } from "./space-row.js"
import { readRunCause } from "./run-cause.js"
import { readTaskContract } from "./task-contract.js"
import {
  sameDirection,
  type TaskDirection,
  TaskDirectionChanged,
  taskDirectionReceipt,
  TaskDirectionReceiptSchema
} from "../work/task-direction.js"
import { taskIsLive, taskMayWakeSql, workError } from "./work-records.js"
import { taskJobId } from "../space-job-id.js"

export const readTaskDirection = Effect.fn("TaskDirection.read")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const [row] = yield* sql<{ readonly text: string; readonly body: string | null }>`
    SELECT text, body FROM space_tasks WHERE item_id = ${itemId}`
  if (row === undefined) return undefined
  const contract = yield* readTaskContract(sql, itemId)
  return {
    itemId,
    text: row.text,
    body: row.body ?? undefined,
    lines: contract.lines
  } satisfies TaskDirection
})

export const CALL_PLAN = {
  noCall: "no_call",
  current: "current",
  needsReview: "needs_review"
} as const

type CallPlan = (typeof CALL_PLAN)[keyof typeof CALL_PLAN]

export const needsReview = (plan: CallPlan): boolean => plan === CALL_PLAN.needsReview

export const readCallPlan = Effect.fn("TaskDirection.readCallPlan")(function* (
  sql: SqlClient.SqlClient,
  call: { readonly runId: string; readonly toolCallId: string }
) {
  const [row] = yield* sql<{
    readonly planned_from_json: string | null
    readonly item_id: string | null
  }>`SELECT planned.planned_from_json,
      json_extract(run.metadata_json, '$.run_context.task.item_id') AS item_id
    FROM tool_calls AS planned JOIN chat_runs AS run ON run.run_id = planned.run_id
    WHERE planned.run_id = ${call.runId} AND planned.tool_call_id = ${call.toolCallId}`
  if (row === undefined) return CALL_PLAN.noCall
  if (row.item_id === null) return CALL_PLAN.current
  if (row.planned_from_json === null) return CALL_PLAN.needsReview
  const planned = yield* decodeJson(TaskDirectionReceiptSchema, row.planned_from_json)
  const direction = yield* readTaskDirection(sql, row.item_id)
  return direction !== undefined && sameDirection(planned, taskDirectionReceipt(direction))
    ? CALL_PLAN.current
    : CALL_PLAN.needsReview
})

export const assertCallPlan = Effect.fn("TaskDirection.assertCallPlan")(function* (
  sql: SqlClient.SqlClient,
  call: { readonly runId: string; readonly toolCallId: string }
) {
  const plan = yield* readCallPlan(sql, call).pipe(
    Effect.mapError((cause) => workError("storage", "Could not check the call's plan", cause))
  )
  if (needsReview(plan))
    return yield* new TaskDirectionChanged({
      message: "The Task changed after this call was planned"
    })
})

export const taskScopeSql = (sql: SqlClient.SqlClient, scope: TaskScope): Statement.Fragment => {
  if (scope.kind === TASK_SCOPE.space) return sql`item.space_id = ${scope.spaceId}`
  if (scope.kind === TASK_SCOPE.chat)
    return sql`item.space_id IS NULL AND item.home_session_id = ${scope.sessionId}`
  return sql`item.space_id IS NULL AND item.home_session_id IS NULL`
}

export const resolveTaskItem = Effect.fn("Work.resolveTaskItem")(
  function* (sql: SqlClient.SqlClient, address: TaskAddress) {
    let match: Statement.Fragment
    if (address.kind === TASK_ADDRESS.item) match = sql`item.item_id = ${address.itemId}`
    else if (address.kind === TASK_ADDRESS.ref) match = sql`item.task_ref = ${address.taskRef}`
    else
      match = sql`item.stable_key = ${yield* Schema.decodeUnknownEffect(WorkTaskKeySchema)(
        address.key
      ).pipe(
        Effect.mapError((cause) => workError("invalid", "Work task key is invalid", cause))
      )} AND ${taskScopeSql(sql, address.scope)}`
    const [row] = yield* sql<{ readonly item_id: string }>`
      SELECT item.item_id FROM space_tasks AS item
      LEFT JOIN spaces AS space ON space.space_id = item.space_id
      WHERE ${match} AND (item.space_id IS NULL OR space.archived_at IS NULL) LIMIT 1`
    if (row === undefined) return yield* workError("not_found", "Task not found")
    return row.item_id
  },
  Effect.mapError((cause) =>
    cause instanceof WorkStoreError ? cause : workError("storage", "Could not find the Task", cause)
  )
)

export const taskSpaceActiveSql = (sql: SqlClient.SqlClient): Statement.Fragment =>
  sql`(space_tasks.space_id IS NULL OR EXISTS (
    SELECT 1 FROM spaces AS space
    WHERE space.space_id = space_tasks.space_id AND space.archived_at IS NULL))`

export const readTask = (
  sql: SqlClient.SqlClient,
  page: (options: SpaceWorkPageOptions) => Effect.Effect<WorkPageRecord, WorkStoreError>,
  address: TaskAddress
): Effect.Effect<TaskRecord, WorkStoreError> =>
  resolveTaskItem(sql, address).pipe(
    Effect.flatMap((itemId) => page(itemPage(itemId))),
    Effect.flatMap(({ items: [task] }) =>
      task === undefined
        ? Effect.fail(workError("not_found", "Task not found"))
        : Effect.succeed(task)
    )
  )

const TodoItemsSchema = Schema.Array(TodoListItemSchema)

export const readRunPlan = Effect.fn("Work.readRunPlan")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const [row] = yield* sql<{ readonly items_json: string }>`
    SELECT todo.items_json FROM session_todos AS todo
    JOIN chat_runs AS run ON run.session_id = todo.session_id
    WHERE run.run_id = ${runId} ORDER BY todo.edited DESC LIMIT 1`
  if (row === undefined) return undefined
  return yield* decodeJson(TodoItemsSchema, row.items_json).pipe(
    Effect.map((items): ReadonlyArray<TodoListItem> | undefined => items),
    Effect.orElseSucceed(() => undefined)
  )
})

export const readTaskIntent = Effect.fn("Work.readTaskIntent")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const [row] = yield* sql<{
    readonly text: string
    readonly body: string | null
    readonly original_body: string | null
    readonly origin_message_id: string | null
    readonly origin_text: string | null
  }>`SELECT task.text, task.body, task.original_body, task.origin_message_id,
      (SELECT message.search_text FROM space_task_sources AS source
        JOIN session_messages AS message
          ON message.session_id = json_extract(source.source, '$.session_id')
        WHERE source.item_id = task.item_id AND json_extract(source.source, '$.kind') = 'chat'
          AND message.message_id = task.origin_message_id LIMIT 1) AS origin_text
    FROM space_tasks AS task WHERE task.item_id = ${itemId}`
  return row === undefined ? undefined : { asked: originalRequest(row).text, now: taskWords(row) }
})

const pendingOnTaskAttempt = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment,
  pending: Statement.Fragment
) => sql`EXISTS (
  SELECT 1 FROM chat_runs AS owner JOIN space_tasks AS question_task
    ON question_task.item_id = json_extract(owner.metadata_json, '$.run_context.task.item_id')
  WHERE question_task.item_id = ${itemId}
    AND json_extract(owner.metadata_json, '$.run_context.task.item_id') = +${itemId}
    AND question_task.generation = json_extract(owner.metadata_json, '$.run_context.task.generation')
    AND (${pending}))`

const ordinaryTaskQuestionSql = (sql: SqlClient.SqlClient, alias: string): Statement.Fragment => {
  const q = sql.literal(alias)
  return sql`${q}.resolution IS NULL AND ${q}.closed_at IS NULL
    AND ${q}.permission_offer_json IS NULL
    AND NOT EXISTS (SELECT 1 FROM task_contract_proposals AS proposal
      WHERE proposal.question_id = ${q}.question_id)`
}

export const hasPendingTaskQuestion = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment
): Statement.Statement<Row> =>
  pendingOnTaskAttempt(
    sql,
    itemId,
    sql`EXISTS (SELECT 1 FROM run_questions AS question
      LEFT JOIN run_question_timers AS timer ON timer.question_id = question.question_id
      WHERE question.run_id = owner.run_id
        AND ${ordinaryTaskQuestionSql(sql, "question")}
        AND (timer.status IS NULL OR timer.status <> 'elapsed'))
      OR ${awaitingApproval(sql, sql`owner.run_id`)}`
  )

const hasDeferredTaskWait = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment
): Statement.Statement<Row> =>
  pendingOnTaskAttempt(
    sql,
    itemId,
    sql`EXISTS (SELECT 1 FROM run_questions AS question
      JOIN run_question_timers AS timer ON timer.question_id = question.question_id
      WHERE question.run_id = owner.run_id
        AND ${ordinaryTaskQuestionSql(sql, "question")}
        AND timer.status = 'elapsed')
      OR EXISTS (SELECT 1 FROM pending_approvals AS approval
        WHERE approval.run_id = owner.run_id
          AND approval.delivery_mode = 'deferred'
          AND approval.status = 'pending')`
  )

export const hasPendingTaskApproval = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment
): Statement.Statement<Row> =>
  pendingOnTaskAttempt(sql, itemId, awaitingApproval(sql, sql`owner.run_id`))

export const BUDGET_SPENT = "Arden used the whole token budget. Raise the cap to let it go on."
export const OPEN_CARD_PARKED = "Finished independent work. Waiting on open cards."

export const blockTaskOnYou = (
  sql: SqlClient.SqlClient,
  input: { readonly where: Statement.Fragment; readonly at: string; readonly fence: boolean }
): Statement.Statement<{ readonly item_id: string; readonly space_id: string | null }> => sql<{
  readonly item_id: string
  readonly space_id: string | null
}>`UPDATE space_tasks SET blocked = 1, waiting_on = 'you', next_attempt_at = NULL,
    generation = generation + ${input.fence ? 1 : 0}, updated_at = MAX(updated_at, ${input.at})
  WHERE ${input.where} RETURNING item_id, space_id`

export const spentBudgetStop = Effect.fn("TaskBlock.spentBudgetStop")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const [row] = yield* sql<{ readonly tokens_used: number }>`
    SELECT budget.tokens_used FROM space_tasks AS item
    JOIN execution_budgets AS budget ON budget.task_item_id = item.item_id
    WHERE item.item_id = ${itemId} AND item.blocked = 1 AND item.waiting_on = 'you'
      AND budget.token_limit IS NOT NULL AND budget.tokens_used >= budget.token_limit
      AND (SELECT event.summary FROM space_task_events AS event
        WHERE event.item_id = item.item_id AND event.event_type = 'blocked'
        ORDER BY event.event_id DESC LIMIT 1) = ${BUDGET_SPENT}`
  return row?.tokens_used
})

export interface AddedTaskHistory {
  readonly event_id: number
  readonly item_id: string
  readonly run_ref: string | null
}

export const journalTaskHistory = Effect.fn("TaskHistory.journal")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"],
  added: ReadonlyArray<AddedTaskHistory>
) {
  for (const row of added) {
    const cause =
      row.run_ref === null
        ? { produced_by: null, chain_depth: 0 }
        : yield* readRunCause(sql, row.run_ref)
    yield* sessionEvents.appendEventInTransaction({
      type: "task_history_added",
      item_id: row.item_id,
      event_id: row.event_id,
      ...cause
    })
  }
})

export const TASK_STOP_CAUSE = {
  providerUnavailable: "provider_unavailable",
  rateLimited: "rate_limited",
  runInterrupted: "run_interrupted",
  requestInvalid: "request_invalid",
  stalled: "stalled",
  failed: "failed"
} as const
export type TaskStopCause = (typeof TASK_STOP_CAUSE)[keyof typeof TASK_STOP_CAUSE]
const RECORD_ONLY_GAP_MS = 2 * 60_000
const TRANSIENT_CAUSE: Readonly<Record<TransientRunErrorCode, string>> = {
  provider_unavailable: "Couldn't reach the model provider",
  rate_limited: "The model provider asked Arden to slow down",
  run_interrupted: "A restart cut the run off"
}

const words = (value: string): string => value.trim().replaceAll(/\s+/g, " ")

export const failureWords = (error: string | null, errorCode: string | null = null): string => {
  const text = error === null ? "" : words(inArdenWords(error))
  if (text.length === 0) return "The run gave up after repeated failures."
  const explained = runFailureText(errorCode, text)
  if (explained.kind === RUN_FAILURE_TEXT.explained)
    return inTaskWords(explained.text).slice(0, 2_000)
  const refusal = providerSentence(text)
  const status = /^(.+?) request failed with status (\d+)/.exec(text)
  return refusal !== undefined && status !== null
    ? `${status[1]} refused the run (HTTP ${status[2]}): ${words(refusal)}`.slice(0, 2_000)
    : text.slice(0, 2_000)
}

const insertEvent = (
  { sql, sessionEvents }: QueueWriter,
  task: { readonly space_id: string | null; readonly item_id: string },
  runRef: string | null,
  eventType: "blocked" | "failed" | "retry_scheduled" | "stalled" | "unblocked",
  summary: string,
  cause: TaskStopCause | null,
  now: string
) =>
  sql<AddedTaskHistory>`INSERT INTO space_task_events
    (space_id, item_id, run_ref, operation_index, event_type, summary, stop_cause, created_at)
    VALUES (${task.space_id}, ${task.item_id}, ${runRef}, NULL, ${eventType}, ${summary}, ${cause}, ${now})
    RETURNING event_id, item_id, run_ref`.pipe(
    Effect.flatMap((added) => journalTaskHistory(sql, sessionEvents, added))
  )

const scheduleRetry = (sql: SqlClient.SqlClient, itemId: string, retryAt: string, now: string) =>
  sql`UPDATE space_tasks SET next_attempt_at = ${retryAt}, updated_at = MAX(updated_at, ${now})
    WHERE item_id = ${itemId}`

export const failTaskItem = Effect.fn("TaskNextMove.fail")(function* (
  writer: QueueWriter,
  input: {
    readonly itemId: string
    readonly error: string | null
    readonly errorCode: string | null
    readonly chatRunId: string | null
    readonly now: string
  }
) {
  const sql = writer.sql
  const task = yield* readJobTask(sql, input.itemId)
  if (task === null || !taskIsLive(task)) return
  const budgetStopped = (yield* spentBudgetStop(sql, input.itemId)) !== undefined
  const transient = TRANSIENT_RUN_ERROR_CODES.find((c) => c === input.errorCode)
  if (transient !== undefined && !budgetStopped) {
    const [streak] = yield* sql<{ readonly failures: number }>`
      SELECT COUNT(*) AS failures FROM automation_runs AS attempt
      WHERE attempt.item_id = ${input.itemId} AND ${countsAsRun(sql, sql`attempt`)}
        AND ${outcomeSql(sql, sql`attempt`)} IN ('failed', 'interrupted')
        AND attempt.started_at > COALESCE((SELECT MAX(done.started_at) FROM automation_runs AS done
          WHERE done.item_id = ${input.itemId} AND done.status = 'completed'
            AND ${countsAsRun(sql, sql`done`)}), '')`
    const delay = ladderStepMs(TASK_RETRY_LADDER_MS, Math.max(streak?.failures ?? 0, 1))
    if (delay !== undefined) {
      const retryAt = iso(Date.parse(input.now) + delay)
      yield* scheduleRetry(sql, input.itemId, retryAt, input.now)
      yield* insertEvent(
        writer,
        task,
        input.chatRunId,
        "retry_scheduled",
        `${TRANSIENT_CAUSE[transient]}; trying again at ${retryAt}.`,
        transient,
        input.now
      )
      return
    }
  }
  const summary =
    transient === undefined
      ? failureWords(input.error, input.errorCode)
      : `${TRANSIENT_CAUSE[transient]}${budgetStopped ? "." : ` ${TASK_RETRY_LADDER_MS.length + 1} times in a row; stopped retrying.`}`
  yield* insertEvent(
    writer,
    task,
    input.chatRunId,
    "failed",
    summary,
    transient ??
      (input.errorCode === CHAT_RUN_ERROR_CODE.requestInvalid
        ? TASK_STOP_CAUSE.requestInvalid
        : TASK_STOP_CAUSE.failed),
    input.now
  )
  if (!budgetStopped)
    yield* sql`UPDATE space_tasks SET blocked = 0, waiting_on = NULL, updated_at = MAX(updated_at, ${input.now})
      WHERE item_id = ${input.itemId}`
})

export const unblockTaskWaitingOnYou = Effect.fn("TaskNextMove.unblockWaitingOnYou")(function* (
  writer: QueueWriter,
  itemId: string,
  now: string,
  summary: string
) {
  const ended = yield* writer.sql<{ readonly space_id: string | null; readonly item_id: string }>`
    UPDATE space_tasks SET blocked = 0, waiting_on = NULL, updated_at = MAX(updated_at, ${now})
    WHERE item_id = ${itemId} AND blocked = 1 AND waiting_on = 'you'
      AND NOT EXISTS (SELECT 1 FROM space_task_holds AS hold WHERE hold.item_id = space_tasks.item_id)
      AND (SELECT event.summary FROM space_task_events AS event
        WHERE event.item_id = space_tasks.item_id AND event.event_type = 'blocked'
        ORDER BY event.event_id DESC LIMIT 1) = ${OPEN_CARD_PARKED}
    RETURNING space_id, item_id`
  for (const task of ended) yield* insertEvent(writer, task, null, "unblocked", summary, null, now)
  return ended.length > 0
})

export const endExternalWaitAtCheck = Effect.fn("TaskNextMove.endExternalWaitAtCheck")(function* (
  writer: QueueWriter,
  itemId: string,
  now: string
) {
  const ended = yield* writer.sql<{ readonly space_id: string | null; readonly item_id: string }>`
    UPDATE space_tasks SET blocked = 0, waiting_on = NULL, updated_at = MAX(updated_at, ${now})
    WHERE item_id = ${itemId} AND blocked = 1 AND waiting_on = 'external'
    RETURNING space_id, item_id`
  for (const task of ended)
    yield* insertEvent(
      writer,
      task,
      null,
      "unblocked",
      "The booked check came due; no longer waiting.",
      null,
      now
    )
})

const firmlyMovedAtSql = (sql: SqlClient.SqlClient, itemId: Statement.Fragment) => sql`COALESCE((
  SELECT MAX(moved.at) FROM (
    SELECT json_extract(evidence.value, '$.recorded_at') AS at
      FROM task_contract_lines AS line, json_each(line.evidence_json) AS evidence
      WHERE line.item_id = ${itemId} AND line.kind = 'criterion'
    UNION ALL SELECT MAX(line.created_at, COALESCE(line.retired_at, ''))
      FROM task_contract_lines AS line WHERE line.item_id = ${itemId}
    UNION ALL SELECT event.created_at FROM space_task_events AS event
      WHERE event.item_id = ${itemId}
        AND (event.event_type IN ('blocked', 'reopened')
          OR (event.event_type IN ('updated', 'scheduled') AND event.run_ref IS NULL))
    UNION ALL SELECT * FROM (SELECT message.created_at FROM space_tasks AS task
      JOIN session_messages AS message ON message.session_id = task.home_session_id
      WHERE task.item_id = ${itemId} AND task.runs_in = 'chat' AND ${ownerWordsSql(sql, sql`message`)}
      ORDER BY message.seq DESC LIMIT 1)
  ) AS moved), '')`

const recordChangedAtSql = (sql: SqlClient.SqlClient, itemId: Statement.Fragment) =>
  sql`COALESCE((SELECT CASE WHEN json_valid(task.continuation_context)
      THEN json_extract(task.continuation_context, '$.written_at') END
    FROM space_tasks AS task WHERE task.item_id = ${itemId}), '')`

const taskMovedAtSql = (sql: SqlClient.SqlClient, itemId: Statement.Fragment) =>
  sql`MAX(${firmlyMovedAtSql(sql, itemId)}, ${recordChangedAtSql(sql, itemId)})`

export const stallStreakSql = (
  sql: SqlClient.SqlClient,
  itemId: string
): Statement.Statement<Row> => sql`(SELECT COUNT(*) FROM space_task_events
  WHERE item_id = ${itemId} AND event_type = 'stalled' AND created_at > ${taskMovedAtSql(sql, sql`${itemId}`)})`

export const stoppedSinceMovedSql = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment
): Statement.Fragment => sql`EXISTS (SELECT 1 FROM space_task_events AS stop
  WHERE stop.item_id = ${itemId} AND stop.event_type = 'failed' AND stop.created_at > ${taskMovedAtSql(sql, itemId)})`

export const keepTaskMoving = Effect.fn("TaskNextMove.keepMoving")(function* (
  writer: QueueWriter,
  input: { readonly itemId: string; readonly chatRunId: string; readonly now: string }
) {
  const sql = writer.sql
  const wakeStart = sql`COALESCE(
    (SELECT run.started_at FROM chat_runs AS run WHERE run.run_id = ${input.chatRunId}),
    ${input.now})`
  const [item] = yield* sql<{
    readonly space_id: string | null
    readonly item_id: string
    readonly runs_in: string
    readonly next_attempt_at: string | null
    readonly moved: number
    readonly recorded: number
    readonly booked: number
    readonly stalls: number
    readonly deferred_wait: number
  }>`SELECT item.space_id, item.item_id, item.runs_in, item.next_attempt_at,
      (${firmlyMovedAtSql(sql, sql`item.item_id`)} >= ${wakeStart}
        OR EXISTS (SELECT 1 FROM chat_runs AS run
          JOIN session_messages AS turn ON turn.session_id = run.session_id
            AND turn.message_id = json_extract(run.metadata_json, '$.turn_id')
          JOIN session_messages AS message ON message.session_id = run.session_id
            AND message.seq >= turn.seq
          WHERE run.run_id = ${input.chatRunId} AND ${ownerWordsSql(sql, sql`message`)})) AS moved,
      (${recordChangedAtSql(sql, sql`item.item_id`)} >= ${wakeStart}) AS recorded,
      -- This run booked a later check (task_wait with a time, task_update).
      (item.next_attempt_at > ${input.now} AND EXISTS (SELECT 1 FROM space_task_events AS booking
        WHERE booking.item_id = item.item_id AND booking.run_ref = ${input.chatRunId}
          AND booking.event_type IN ('scheduled', 'updated'))) AS booked,
      ${stallStreakSql(sql, input.itemId)} AS stalls,
      ${hasDeferredTaskWait(sql, sql`item.item_id`)} AS deferred_wait
    FROM space_tasks AS item
    WHERE item.item_id = ${input.itemId} AND ${taskMayWakeSql(sql, "item")}
      AND NOT ${hasPendingTaskQuestion(sql, sql`item.item_id`)}
      AND NOT ${stoppedSinceMovedSql(sql, sql`item.item_id`)}
      AND NOT EXISTS (SELECT 1 FROM automation_event_queue AS waiting
        WHERE waiting.task_id = ${taskJobId(input.itemId)} AND waiting.claimed_at IS NULL)`
  if (item === undefined) return
  if (item.moved === 1) {
    if (item.runs_in === SPACE_TASK_RUNS_IN.background && item.next_attempt_at === null)
      yield* scheduleRetry(sql, item.item_id, input.now, input.now)
    return
  }
  if (item.recorded === 1 || item.booked === 1) {
    const floor = iso(Date.parse(input.now) + RECORD_ONLY_GAP_MS)
    const nextAt =
      item.booked === 1 && item.next_attempt_at !== null && item.next_attempt_at > floor
        ? item.next_attempt_at
        : floor
    if (nextAt !== item.next_attempt_at) yield* scheduleRetry(sql, item.item_id, nextAt, input.now)
    return
  }
  if (item.deferred_wait === 1) {
    yield* blockTaskOnYou(sql, {
      where: sql`item_id = ${item.item_id}`,
      at: input.now,
      fence: false
    })
    yield* insertEvent(writer, item, input.chatRunId, "blocked", OPEN_CARD_PARKED, null, input.now)
    return
  }
  const delay = ladderStepMs(TASK_STILL_LADDER_MS, item.stalls + 1)
  if (delay === undefined) {
    yield* failTaskItem(writer, {
      itemId: item.item_id,
      error: `Arden stopped this Task: its last ${STUCK_AFTER_WAKES} steps moved nothing (no criterion met, no change to its state record). Say how to go on, or Retry.`,
      errorCode: null,
      chatRunId: input.chatRunId,
      now: input.now
    })
    yield* sql`UPDATE space_tasks SET next_attempt_at = NULL WHERE item_id = ${item.item_id}`
    return
  }
  const retryAt = iso(Date.parse(input.now) + delay)
  yield* scheduleRetry(sql, item.item_id, retryAt, input.now)
  yield* insertEvent(
    writer,
    item,
    input.chatRunId,
    "stalled",
    `This step moved nothing: no criterion met, no change to its state record. Looking again at ${retryAt}.`,
    "stalled",
    input.now
  )
})

export const settleTaskRun = Effect.fn("TaskNextMove.settleTaskRun")(function* (
  writer: QueueWriter,
  runId: string,
  now: string
) {
  const [run] = yield* writer.sql<{
    readonly item_id: string
    readonly status: string
    readonly error_code: string | null
    readonly error_message: string | null
  }>`SELECT json_extract(run.metadata_json, '$.run_context.task.item_id') AS item_id,
      run.status, run.error_code, run.error_message
    FROM chat_runs AS run JOIN sessions AS session ON session.session_id = run.session_id
    WHERE run.run_id = ${runId}
      AND json_extract(run.metadata_json, '$.run_context.task.item_id') IS NOT NULL
      AND session.session_type <> 'agent'
      AND NOT EXISTS (SELECT 1 FROM automation_runs AS attempt
        WHERE attempt.item_id = json_extract(run.metadata_json, '$.run_context.task.item_id')
          AND attempt.task_id IS NOT NULL AND attempt.status = 'running')`
  if (run === undefined) return
  if (run.status === STORED_RUN_STATUS.completed)
    return yield* keepTaskMoving(writer, { itemId: run.item_id, chatRunId: runId, now })
  if (
    run.status === STORED_RUN_STATUS.error ||
    run.status === STORED_RUN_STATUS.failed ||
    run.status === STORED_RUN_STATUS.interrupted
  )
    return yield* failTaskItem(writer, {
      itemId: run.item_id,
      error: run.error_message,
      errorCode: run.error_code,
      chatRunId: runId,
      now
    })
})

export interface WorkEvents {
  readonly taskEvent: (
    spaceId: string | null,
    itemId: string,
    eventType: SpaceTaskEventType,
    summary: string,
    at: string,
    runId?: string,
    contentKind?: "summary" | "result",
    resultSummary?: string
  ) => Effect.Effect<void, WorkStoreError, UnitOfWork>
}

export const makeWorkEvents = (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"]
): WorkEvents => ({
  taskEvent: (
    spaceId,
    itemId,
    eventType,
    summary,
    at,
    runId,
    contentKind = "summary",
    resultSummary
  ) =>
    sql<AddedTaskHistory>`INSERT INTO space_task_events
      (space_id, item_id, run_ref, operation_index, event_type, summary, content_kind, created_at, result_summary)
      VALUES (${spaceId}, ${itemId}, ${runId ?? null}, NULL, ${eventType}, ${summary}, ${contentKind}, ${at}, ${resultSummary ?? null})
      RETURNING event_id, item_id, run_ref`.pipe(
      Effect.flatMap((added) => journalTaskHistory(sql, sessionEvents, added)),
      Effect.mapError((cause) =>
        workError("storage", "Could not record the Space task event", cause)
      )
    )
})

export const recordTaskReport = (
  { sql, sessionEvents }: QueueWriter,
  runId: string
): Effect.Effect<void, WorkStoreError, UnitOfWork> =>
  sql<AddedTaskHistory>`INSERT INTO space_task_events
    (space_id, item_id, run_ref, operation_index, event_type, summary, created_at)
    SELECT task.space_id, attempt.item_id, attempt.chat_run_id, NULL, 'reported',
      substr(trim(replace(replace(attempt.result, char(13), ' '), char(10), ' ')), 1, 2000), attempt.ended_at
    FROM automation_runs AS attempt JOIN space_tasks AS task ON task.item_id = attempt.item_id
    WHERE attempt.chat_run_id = ${runId} AND ${outcomeSql(sql, sql`attempt`)} IN ('finished', 'blocked')
      AND attempt.ended_at IS NOT NULL AND length(trim(attempt.result)) > 0
      AND NOT EXISTS (SELECT 1 FROM space_task_events AS event
        WHERE event.run_ref = attempt.chat_run_id
          AND event.event_type IN ${sql.in(["done", "reported"] as const)} AND event.run_ref IS NOT NULL)
    RETURNING event_id, item_id, run_ref`.pipe(
    Effect.flatMap((added) => journalTaskHistory(sql, sessionEvents, added)),
    Effect.mapError((cause) => workError("storage", "Could not record the Task report", cause))
  )
