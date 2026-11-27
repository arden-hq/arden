import type { SqlClient } from "effect/unstable/sql"
import {
  ATTEMPT_END,
  ATTEMPT_RUN,
  ATTEMPT_TEXT,
  RUN_PAGE,
  RUN_PAGE_NEXT,
  type WorkerAttemptPageOptions
} from "@arden-hq/protocol/runs"
import { DateTime, Effect, Schema } from "effect"
import {
  WorkerAttemptPageOptionsSchema,
  WorkerAttemptPageSchema
} from "@arden-hq/protocol/effect/runs"
import { countOf } from "@arden-hq/std/count"
import { decodeCreateSpaceTaskCommentInputEffect } from "@arden-hq/protocol/effect/spaces/work"
import {
  type CreateSpaceTaskCommentInput,
  isTaskUnfinished,
  SPACE_TASK_CREATED_BY,
  SPACE_TASK_EVENT_TYPE,
  SPACE_TASK_OWNER,
  SPACE_TASK_RUNS_IN,
  type SpaceTaskActor,
  TASK_ACTIVITY,
  TASK_STATUS
} from "@arden-hq/protocol/spaces/work"

import type { PersistenceDeps } from "./deps.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { JOB_PURPOSE } from "../job-classification.js"
import { JOB_SUBJECT_KIND, taskJobId } from "../space-job-id.js"
import { RecordedHistoryError } from "../history.js"
import { RunOriginSchema, wireRunContext } from "../runs/stored-context.js"
import { STORE_REASON } from "../errors.js"
import { TaskDirectionChanged } from "../work/task-direction.js"
import { assertRunTaskAuthority } from "./run-authority.js"
import { captureMutationVersions } from "./mutation-links.js"
import { decodeJson } from "./json.js"
import {
  decodeTaskUpdateRequestEffect,
  decodeUpdateSpaceTaskPatchEffect,
  type TaskPatch
} from "../work/task-patch.js"
import { decodeWorkComment, taskStandsSql, type WorkCommentRow, workError } from "./work-records.js"
import {
  decodeWorkItem as decodeWorkItemWithSources,
  ensureTaskBudget,
  liftsBudgetStop,
  makeInChatTaskStore,
  makeWorkSourceSql,
  readWorkState,
  requireInChatHome,
  stopSpentTasks,
  workActivitySql,
  workItemColumns,
  type WorkItemRow
} from "./work-items.js"
import { freshRow } from "./automation-enqueue.js"
import { makeSpaceJobSql } from "./space-jobs.js"
import { makeTaskContractSql } from "./task-contract.js"
import { makeWorkCaptureSql } from "./work-capture.js"
import { makeWorkDeliverySql } from "./work-deliveries.js"
import {
  makeTaskContextReads,
  makeWorkAttachments,
  makeWorkPage,
  makeWorkVisibility,
  verifyTaskCompletion
} from "./work-page.js"
import { makeWorkQuestionSql } from "./work-questions.js"
import { readInferenceReview } from "./work-inference.js"
import { readRecordedHistory } from "./recorded-history.js"
import { countsAsRun, readWorkOwner } from "./automation-rows.js"
import { spaceChoices } from "../spaces/store.js"
import {
  assertCallPlan,
  makeWorkEvents,
  readTask,
  resolveTaskItem,
  spentBudgetStop,
  taskSpaceActiveSql,
  type WorkEvents
} from "./task-next-move.js"
import { stampTaskState, taskStateWrite } from "../work/task-state.js"
import { renameOwnedJob, type SpaceJobSql, taskWaker } from "./space-row.js"
import { type TaskAddress, WorkStore, WorkStoreError } from "../work/store.js"
import { type TaskRecord, TaskRecordSchema } from "../work/task-record.js"

type JobTarget = (
  originAutomationId: string,
  key: string,
  requestedSpaceId: string | undefined
) => Effect.Effect<TaskAddress, WorkStoreError>

const makeWorkJobTarget = (sql: SqlClient.SqlClient): JobTarget => {
  const jobOrigin = Effect.fn("SqliteWorkStore.jobOrigin")(function* (originAutomationId: string) {
    const storage = (cause: unknown) =>
      workError("storage", "Could not resolve job ownership", cause)
    const owner = yield* readWorkOwner(sql, originAutomationId).pipe(Effect.mapError(storage))
    if (owner === undefined) return yield* workError("invalid", "This job cannot change Tasks")
    switch (owner.kind) {
      case JOB_SUBJECT_KIND.task: {
        const items = yield* sql<{ readonly stable_key: string | null }>`
          SELECT stable_key FROM space_tasks WHERE item_id = ${owner.itemId}
        `.pipe(Effect.mapError(storage))
        return {
          spaceId: owner.spaceId ?? undefined,
          stableKey: items[0]?.stable_key ?? null,
          itemId: owner.itemId
        }
      }
      case JOB_SUBJECT_KIND.automation: {
        if (owner.purpose === JOB_PURPOSE.system)
          return yield* workError("invalid", "This job cannot change Tasks")
        const chats = yield* sql<{ readonly space_id: string | null }>`
          SELECT space_id FROM sessions
          WHERE session_id = ${owner.authored.chatId} AND archived_at IS NULL
        `.pipe(Effect.mapError(storage))
        return { spaceId: chats[0]?.space_id ?? undefined, stableKey: null, itemId: null }
      }
    }
  })

  const spaceChoiceWords = sql<{ readonly space_id: string; readonly name: string }>`
    SELECT space_id, name FROM spaces WHERE archived_at IS NULL ORDER BY name, space_id
  `.pipe(
    Effect.map(spaceChoices),
    Effect.mapError((cause) => workError("storage", "Could not list the Spaces", cause))
  )

  const jobSpace = Effect.fn("SqliteWorkStore.jobSpace")(function* (
    origin: { readonly spaceId: string | undefined },
    requestedSpaceId: string | undefined
  ) {
    const spaceId = requestedSpaceId ?? origin.spaceId
    if (spaceId === undefined)
      return yield* workError(
        "invalid",
        `This run's chat is in no Space, so name the Space for the Task. ${yield* spaceChoiceWords}`
      )
    if (requestedSpaceId === undefined) return spaceId
    const active = yield* sql`
      SELECT 1 FROM spaces WHERE space_id = ${requestedSpaceId} AND archived_at IS NULL
    `.pipe(Effect.mapError((cause) => workError("storage", "Could not validate the Space", cause)))
    if (active.length === 0)
      return yield* workError(
        "not_found",
        `No active Space has id '${requestedSpaceId}'. ${yield* spaceChoiceWords}`
      )
    return spaceId
  })

  return Effect.fn("SqliteWorkStore.jobTarget")(function* (
    originAutomationId: string,
    key: string,
    requestedSpaceId: string | undefined
  ) {
    const origin = yield* jobOrigin(originAutomationId)
    if (origin.stableKey !== null && origin.stableKey !== key) {
      return yield* workError("invalid", "This job cannot mutate that Space task")
    }
    if (
      origin.spaceId !== undefined &&
      requestedSpaceId !== undefined &&
      requestedSpaceId !== origin.spaceId
    )
      return yield* workError("invalid", "This job can change only Tasks on its own Space")
    if (origin.itemId !== null) return { kind: "item", itemId: origin.itemId }
    return {
      kind: "key",
      scope: { kind: "space", spaceId: yield* jobSpace(origin, requestedSpaceId) },
      key
    }
  })
}

const attemptText = (text: string | null) =>
  text === null ? { kind: ATTEMPT_TEXT.none } : { kind: ATTEMPT_TEXT.text, text }

const nextAttemptPage = (lastId: number | undefined) =>
  lastId === undefined ? { kind: RUN_PAGE_NEXT.end } : { kind: RUN_PAGE_NEXT.more, cursor: lastId }

interface AttemptRow {
  readonly id: number
  readonly run_id: string | null
  readonly session_id: string | null
  readonly origin: string
  readonly item_id: string
  readonly task_generation: number
  readonly status: string
  readonly started_at: string
  readonly ended_at: string | null
  readonly result: string | null
  readonly error: string | null
}

const makeWorkAttempts = (sql: SqlClient.SqlClient) =>
  Effect.fn("Work.attempts")(function* (itemId: string, input: WorkerAttemptPageOptions) {
    const options = yield* Schema.decodeUnknownEffect(WorkerAttemptPageOptionsSchema)(input).pipe(
      Effect.mapError((cause) => workError("invalid", "Invalid attempts page", cause))
    )
    const limit = options.limit
    const before = options.page.kind === RUN_PAGE.after ? options.page.cursor : null
    const rows = yield* sql<AttemptRow>`
    SELECT attempt.id, attempt.chat_run_id AS run_id, attempt.chat_session_id AS session_id,
      attempt.origin, attempt.item_id, attempt.task_generation,
      COALESCE(run.status, attempt.status) AS status, attempt.started_at, attempt.ended_at,
      attempt.result, attempt.error
    FROM automation_runs AS attempt
    LEFT JOIN chat_runs AS run ON run.run_id = attempt.chat_run_id
    WHERE attempt.item_id = ${itemId} AND ${countsAsRun(sql, sql`attempt`)}
      AND (${before} IS NULL OR attempt.id < ${before})
    ORDER BY attempt.id DESC LIMIT ${limit + 1}
  `.pipe(Effect.mapError((cause) => workError("storage", "Could not read worker attempts", cause)))
    const visible = rows.slice(0, limit)
    const attempts = yield* Effect.forEach(
      visible,
      Effect.fn(function* (row) {
        const { origin, item_id, task_generation } = row
        return {
          id: row.id,
          run:
            row.run_id === null || row.session_id === null
              ? { kind: ATTEMPT_RUN.none }
              : { kind: ATTEMPT_RUN.run, run_id: row.run_id, session_id: row.session_id },
          status: row.status,
          started_at: row.started_at,
          end:
            row.ended_at === null
              ? { kind: ATTEMPT_END.open }
              : { kind: ATTEMPT_END.ended, at: row.ended_at },
          result: attemptText(row.result),
          error: attemptText(row.error),
          context: wireRunContext({
            origin: yield* decodeJson(RunOriginSchema, origin).pipe(
              Effect.mapError((cause) =>
                workError("storage", "Stored attempt origin is corrupt", cause)
              )
            ),
            task: { item_id, generation: task_generation }
          })
        }
      })
    )
    return yield* Schema.decodeUnknownEffect(WorkerAttemptPageSchema)({
      attempts,
      next: nextAttemptPage(rows.length > limit ? visible.at(-1)?.id : undefined)
    }).pipe(Effect.mapError((cause) => workError("storage", "Stored attempts are corrupt", cause)))
  })

const makeTaskComments = ({
  writer,
  jobTarget
}: Pick<PersistenceDeps, "writer"> & { readonly jobTarget: JobTarget }) => {
  const sql = writer.sql
  const commentFor = Effect.fn("SqliteWorkStore.commentFor")(function* (
    address: TaskAddress,
    input: CreateSpaceTaskCommentInput,
    actor: SpaceTaskActor,
    runId?: string,
    toolCallId?: string
  ) {
    const valid = yield* decodeCreateSpaceTaskCommentInputEffect(input).pipe(
      Effect.mapError((cause) => workError("invalid", "Invalid Space task comment", cause))
    )
    const now = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const itemId = yield* resolveTaskItem(sql, address)
          const tasks = yield* sql<Pick<WorkItemRow, "item_id" | "space_id">>`
          SELECT item_id, space_id FROM space_tasks WHERE item_id = ${itemId}
        `
          const task = tasks[0]
          if (task === undefined) return yield* workError("not_found", "Space task not found")
          if (runId) yield* assertRunTaskAuthority(sql, runId, task.item_id)
          if (runId && toolCallId) yield* assertCallPlan(sql, { runId, toolCallId })
          const rows = yield* sql<WorkCommentRow>`
          INSERT INTO space_task_comments (space_id, item_id, author, body, created_at, kind)
          VALUES (${task.space_id}, ${task.item_id}, ${actor}, ${valid.body}, ${now}, 'note')
          RETURNING comment_id, space_id, item_id, author, body, created_at, kind
        `
          const row = rows[0]
          if (row === undefined)
            return yield* workError("storage", "Space task comment insert returned no row")
          return yield* decodeWorkComment(row)
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof WorkStoreError || cause instanceof TaskDirectionChanged
            ? cause
            : workError("storage", "Could not create Space task comment", cause)
        )
      )
  })

  const comment: WorkStore["Service"]["comment"] = (address, input, runId, toolCallId) =>
    commentFor(
      address,
      input,
      runId ? SPACE_TASK_CREATED_BY.worker : SPACE_TASK_CREATED_BY.user,
      runId,
      toolCallId
    )

  const commentFromJob = Effect.fn("SqliteWorkStore.commentFromJob")(function* (
    originAutomationId: string,
    key: string,
    input: CreateSpaceTaskCommentInput,
    requestedSpaceId?: string,
    runId?: string,
    toolCallId?: string
  ) {
    const target = yield* jobTarget(originAutomationId, key, requestedSpaceId)
    return yield* commentFor(target, input, SPACE_TASK_CREATED_BY.worker, runId, toolCallId)
  })

  return { comment, commentFromJob }
}

const describedTaskFields = [
  "text",
  "body",
  "status",
  "owner",
  "runs_in",
  "token_budget",
  "blocked",
  "waiting_on",
  "due_at"
] as const

const summarizedTaskFields = [...describedTaskFields, "next_attempt_at"] as const

const mutableTaskFields = [...summarizedTaskFields, "completed_at"] as const

const unscheduledTaskFields = [...describedTaskFields, "completed_at"] as const

const normalizeBlockState = (
  current: Pick<TaskRecord, "blocked" | "waiting_on">,
  patch: TaskPatch
) => {
  if (!Object.hasOwn(patch, "blocked") && !Object.hasOwn(patch, "waiting_on")) {
    return Effect.succeed({ blocked: current.blocked, waiting_on: current.waiting_on })
  }

  const blocked = patch.blocked ?? current.blocked
  if (!blocked) {
    if (
      Object.hasOwn(patch, "waiting_on") &&
      patch.waiting_on !== undefined &&
      patch.waiting_on !== null
    ) {
      return Effect.fail(workError("invalid", "waiting_on is only meaningful on a blocked task"))
    }
    return Effect.succeed({ blocked: false, waiting_on: null })
  }

  const waitingOn = Object.hasOwn(patch, "waiting_on") ? patch.waiting_on : current.waiting_on
  if (waitingOn === null || waitingOn === undefined) {
    return Effect.fail(workError("invalid", "a blocked task must say what it waits on"))
  }
  return Effect.succeed({ blocked: true, waiting_on: waitingOn })
}

const taskChanged = (current: TaskRecord, next: TaskRecord): boolean =>
  mutableTaskFields.some((field) => current[field] !== next[field])

const onlyScheduleChanged = (current: TaskRecord, next: TaskRecord): boolean =>
  unscheduledTaskFields.every((field) => current[field] === next[field])

type SummarizedTaskField = (typeof summarizedTaskFields)[number]

const changeWords: { readonly [Field in SummarizedTaskField]: (next: TaskRecord) => string } = {
  text: (next) => `Renamed Task to ${next.text}.`,
  body: () => "Task details updated.",
  status: (next) => `Status changed to ${next.status}.`,
  owner: (next) =>
    next.owner === SPACE_TASK_OWNER.worker ? "Assigned to Arden." : "Assigned to you.",
  runs_in: (next) =>
    next.runs_in === SPACE_TASK_RUNS_IN.chat
      ? "Arden works on it in its chat."
      : "Arden works on it in the background.",
  token_budget: (next) =>
    next.token_budget === null
      ? "Token budget removed."
      : `Token budget set to ${countOf(next.token_budget, "token")}.`,
  blocked: (next) => (next.blocked ? "Task blocked." : "Task unblocked."),
  waiting_on: (next) =>
    next.waiting_on === null ? "Waiting cleared." : `Waiting on ${next.waiting_on}.`,
  due_at: (next) =>
    next.due_at === null ? "Due date removed." : `Due date set to ${next.due_at}.`,
  next_attempt_at: (next) =>
    next.next_attempt_at === null
      ? "Next check removed."
      : `Next check scheduled for ${next.next_attempt_at}.`
}

const taskChangeWords = (current: TaskRecord, next: TaskRecord): string =>
  summarizedTaskFields
    .filter((field) => current[field] !== next[field])
    .map((field) => changeWords[field](next))
    .join(" ")

const BLOCK_STRIKE_LIMIT = 3

interface TaskBlockLoop {
  readonly strike: (itemId: string, reason: string) => Effect.Effect<boolean, WorkStoreError>
  readonly forget: (itemId: string) => Effect.Effect<void, WorkStoreError>
  readonly breakLoop: (
    spaceId: string | null,
    itemId: string,
    reason: string,
    at: string
  ) => Effect.Effect<void, WorkStoreError, UnitOfWork>
}

const makeTaskBlockLoop = ({
  sql,
  taskEvent,
  spaceJobs
}: {
  readonly sql: SqlClient.SqlClient
  readonly taskEvent: WorkEvents["taskEvent"]
  readonly spaceJobs: SpaceJobSql
}): TaskBlockLoop => {
  const strike = Effect.fn("SqliteWorkStore.rememberBlock")(function* (
    itemId: string,
    reason: string
  ) {
    const rows = yield* sql<Pick<WorkItemRow, "block_count">>`
      UPDATE space_tasks
      SET block_count = CASE WHEN last_block_reason IS ${reason} THEN block_count + 1 ELSE 1 END,
          last_block_reason = ${reason}
      WHERE item_id = ${itemId}
      RETURNING block_count
    `.pipe(
      Effect.mapError((cause) =>
        workError("storage", "Could not record the Space task block", cause)
      )
    )
    const row = rows[0]
    if (row === undefined) return yield* workError("not_found", "Space task not found")
    return row.block_count >= BLOCK_STRIKE_LIMIT
  })

  const forget = (itemId: string) =>
    sql`
    UPDATE space_tasks
    SET block_count = 0, last_block_reason = NULL
    WHERE item_id = ${itemId}
  `.pipe(
      Effect.asVoid,
      Effect.mapError((cause) =>
        workError("storage", "Could not clear the Space task blocks", cause)
      )
    )

  const breakLoop = Effect.fn("SqliteWorkStore.breakBlockLoop")(function* (
    spaceId: string | null,
    itemId: string,
    reason: string,
    at: string
  ) {
    yield* taskEvent(spaceId, itemId, "block_loop", reason, at)
    return yield* spaceJobs
      .stopTask(itemId)
      .pipe(
        Effect.mapError((cause) => workError("storage", "Could not stop the Space task job", cause))
      )
  })

  return { strike, forget, breakLoop }
}

const makeWorkExecution = (sql: SqlClient.SqlClient): WorkStore["Service"]["execution"] =>
  Effect.fn("Work.execution")(function* (itemId) {
    const rows = yield* sql<{
      readonly status: TaskRecord["status"]
      readonly activity: TaskRecord["activity"]
      readonly next_attempt_at: string | null
      readonly can_run: number
      readonly queued: number
    }>`SELECT task.status, ${workActivitySql(sql, sql`task`)} AS activity,
        task.next_attempt_at,
        (task.owner = 'worker' AND (task.space_id IS NULL
          OR space.archived_at IS NULL)) AS can_run,
        (${taskStandsSql(sql, "task")} AND EXISTS (SELECT 1 FROM automation_event_queue AS pending
          WHERE pending.task_id = 'task:' || task.item_id)) AS queued
      FROM space_tasks AS task LEFT JOIN spaces AS space ON space.space_id = task.space_id
      WHERE task.item_id = ${itemId}`.pipe(
      Effect.mapError((cause) => workError("storage", "Could not read Task execution", cause))
    )
    const task = rows[0]
    if (task === undefined) return yield* workError("not_found", "Task not found")
    if (task.status !== TASK_STATUS.open) return { kind: "inactive", state: task.status }
    if (task.activity === TASK_ACTIVITY.working) return { kind: "working" }
    if (task.activity === TASK_ACTIVITY.needs_you || task.activity === TASK_ACTIVITY.on_hold)
      return { kind: "inactive", state: task.activity }
    if (task.can_run && task.next_attempt_at !== null)
      return { kind: "scheduled", at: task.next_attempt_at }
    if (task.can_run && task.queued) return { kind: "queued" }
    if (task.activity !== TASK_ACTIVITY.idle) return { kind: "inactive", state: task.activity }
    return { kind: "saved" }
  })

const utcInstant = (value: string | null): string | null =>
  value === null ? null : new Date(value).toISOString()

export const makeWorkStore = ({
  writer,
  sessionEvents,
  reader,
  diagnostics
}: Pick<
  PersistenceDeps,
  "writer" | "sessionEvents" | "reader" | "diagnostics"
>): WorkStore["Service"] => {
  const sql = writer.sql
  const page = makeWorkPage({ writer, reader })
  const spaceJobs = makeSpaceJobSql(sql, sessionEvents)
  const sources = makeWorkSourceSql(sql)
  const decodeWorkItem = (row: WorkItemRow) =>
    sources
      .read([row.item_id])
      .pipe(
        Effect.flatMap((byItem) =>
          readWorkState(sql, [row.item_id]).pipe(
            Effect.flatMap((activity) =>
              decodeWorkItemWithSources(
                row,
                byItem.get(row.item_id) ?? [],
                activity.get(row.item_id)
              )
            )
          )
        )
      )

  const { taskEvent } = makeWorkEvents(sql, sessionEvents)

  const blocks = makeTaskBlockLoop({ sql, taskEvent, spaceJobs })

  const { create, createFromChat, createInChat } = makeWorkCaptureSql({
    writer,
    sessionEvents,
    taskEvent
  })
  const inferenceReview: WorkStore["Service"]["inferenceReview"] = (spaceId) =>
    readInferenceReview({ sql: reader, consistent: writer.snapshot }, spaceId)

  const updateFor = Effect.fn("SqliteWorkStore.updateFor")(function* (
    address: TaskAddress,
    expectedUpdatedAt: string,
    patch: TaskPatch,
    actor: SpaceTaskActor,
    runId?: string,
    fromJob = false,
    toolCallId?: string
  ) {
    const validPatch = yield* decodeUpdateSpaceTaskPatchEffect(patch).pipe(
      Effect.mapError((cause) => workError("invalid", "Invalid Space task update", cause))
    )
    const validRequest = yield* decodeTaskUpdateRequestEffect(expectedUpdatedAt, validPatch).pipe(
      Effect.mapError((cause) =>
        workError("invalid", "Expected work task timestamp is invalid", cause)
      )
    )
    const expectedTimestamp = validRequest.expected_updated_at
    const byWorker = actor === SPACE_TASK_CREATED_BY.worker

    return yield* writer
      .transact(
        Effect.gen(function* () {
          const itemId = yield* resolveTaskItem(sql, address)
          const recordVersions = yield* captureMutationVersions(sql, {
            domain: "task",
            id: itemId,
            identity:
              runId !== undefined && toolCallId !== undefined ? { runId, toolCallId } : undefined
          })
          const rows = yield* sql<WorkItemRow & { readonly continuation_context: string | null }>`
        SELECT continuation_context, ${workItemColumns(sql)}
        FROM space_tasks
        WHERE item_id = ${itemId}
        LIMIT 1
      `.pipe(
            Effect.mapError((cause) =>
              workError("storage", "Could not load Space task for update", cause)
            )
          )
          const row = rows[0]
          if (row === undefined) {
            return yield* workError("not_found", "Space task not found")
          }

          const attemptOf = runId
            ? yield* assertRunTaskAuthority(sql, runId, row.item_id)
            : undefined
          if (runId && toolCallId) yield* assertCallPlan(sql, { runId, toolCallId })
          const ownAttempt = runId ? attemptOf !== undefined : byWorker
          const { continuation_context: currentContext, ...publicRow } = row
          const current = yield* decodeWorkItem(publicRow)
          const currentAt = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
            current.updated_at
          ).pipe(
            Effect.mapError((cause) =>
              workError("storage", "Stored Space task timestamp is corrupt", cause)
            )
          )
          if (current.updated_at !== expectedTimestamp) {
            return yield* workError("conflict", "Work task changed since it was loaded")
          }

          if (fromJob && validPatch.body !== undefined && attemptOf !== row.item_id)
            return yield* workError("conflict", "A run may change the body only of its own Task")
          if (byWorker && validPatch.token_budget !== undefined)
            return yield* workError("invalid", "Only you change a Task's token budget")
          const resumed =
            validPatch.token_budget !== undefined &&
            !Object.hasOwn(validPatch, "blocked") &&
            !Object.hasOwn(validPatch, "waiting_on") &&
            liftsBudgetStop(yield* spentBudgetStop(sql, row.item_id), validPatch.token_budget)
          const blockState = resumed
            ? { blocked: false, waiting_on: null }
            : yield* normalizeBlockState(current, validPatch)
          const status = validPatch.status ?? current.status
          const statusChanged = status !== current.status
          if (validPatch.completion_result !== undefined && !statusChanged) {
            return yield* workError("invalid", "A completion result requires a new Done transition")
          }
          if (
            byWorker &&
            statusChanged &&
            status === TASK_STATUS.done &&
            !validPatch.completion_result
          ) {
            return yield* workError(
              "invalid",
              "Worker completion must include completion_result in the same update"
            )
          }
          const completionResult =
            byWorker && statusChanged && status === TASK_STATUS.done
              ? yield* verifyTaskCompletion({ sql, itemId: row.item_id, runId, patch: validPatch })
              : validPatch.completion_result
          const {
            completion_result: _result,
            completion_evidence: _evidence,
            completion_note: _note,
            continuation_context: _context,
            ...taskPatch
          } = validPatch
          const candidate = {
            ...current,
            ...taskPatch,
            ...blockState,
            status,
            completed_at: current.completed_at,
            updated_at: current.updated_at
          }
          const live = isTaskUnfinished(candidate.status)
          if (
            candidate.runs_in === SPACE_TASK_RUNS_IN.chat &&
            live &&
            (current.runs_in !== SPACE_TASK_RUNS_IN.chat || current.status !== candidate.status)
          ) {
            if (current.home_session_id === null)
              return yield* workError(
                "invalid",
                "This Task belongs to no chat. Ask for it in a chat to move it there"
              )
            yield* requireInChatHome(sql, {
              sessionId: current.home_session_id,
              itemId: row.item_id
            })
          }
          const publicChanged = taskChanged(current, candidate)
          const statePatch = validPatch.continuation_context
          const stateSections =
            statePatch === undefined || statePatch === null
              ? undefined
              : yield* taskStateWrite(currentContext, statePatch, runId)
          const stateWritten =
            statePatch === null ? currentContext !== null : stateSections !== undefined
          if (!publicChanged && !stateWritten) {
            return current
          }

          const now = yield* DateTime.now
          const updatedAtValue =
            DateTime.toEpochMillis(now) > DateTime.toEpochMillis(currentAt)
              ? now
              : DateTime.add(currentAt, { milliseconds: 1 })
          const updatedAt = DateTime.formatIso(updatedAtValue)
          let context = currentContext
          if (statePatch === null) context = null
          else if (stateSections !== undefined)
            context = stampTaskState(stateSections, { at: updatedAt, runId })
          const finished = !isTaskUnfinished(status)
          let completedAt = current.completed_at
          if (statusChanged) completedAt = finished ? updatedAt : null

          const blockReason =
            blockState.blocked && (!current.blocked || blockState.waiting_on !== current.waiting_on)
              ? blockState.waiting_on
              : null
          const stopped = blockReason !== null && (yield* blocks.strike(row.item_id, blockReason))
          if (statusChanged && status === TASK_STATUS.done) yield* blocks.forget(row.item_id)

          const next = yield* Schema.decodeUnknownEffect(TaskRecordSchema)({
            ...candidate,
            completed_at: completedAt,
            updated_at: updatedAt,
            next_attempt_at: stopped ? null : candidate.next_attempt_at
          }).pipe(
            Effect.mapError((cause) => workError("invalid", "Invalid Space task update", cause))
          )

          const updatedRows = yield* sql<WorkItemRow>`
        UPDATE space_tasks
        SET continuation_context = ${context},
            text = ${next.text},
            body = ${next.body},
            status = ${next.status},
            owner = ${next.owner},
            runs_in = ${next.runs_in},
            token_budget = ${next.token_budget},
            blocked = ${next.blocked ? 1 : 0},
            waiting_on = ${next.waiting_on},
            due_at = ${next.due_at},
            next_attempt_at = ${utcInstant(next.next_attempt_at)},
            updated_at = ${next.updated_at},
            completed_at = ${next.completed_at}
        WHERE item_id = ${itemId}
          AND updated_at = ${expectedTimestamp}
          AND ${taskSpaceActiveSql(sql)}
        RETURNING ${workItemColumns(sql)}
      `.pipe(Effect.mapError((cause) => workError("storage", "Could not update Space task", cause)))
          const updatedRow = updatedRows[0]
          if (updatedRow === undefined) {
            return yield* workError("conflict", "Work task changed since it was loaded")
          }
          if (
            current.token_budget !== next.token_budget ||
            (next.runs_in === SPACE_TASK_RUNS_IN.chat &&
              current.runs_in !== SPACE_TASK_RUNS_IN.chat)
          )
            yield* ensureTaskBudget(sql, updatedRow.item_id, next.token_budget)
          const spent = yield* stopSpentTasks(
            { sql, sessionEvents },
            { itemId: updatedRow.item_id },
            updatedAt
          )

          const changeType =
            blockReason === null ? SPACE_TASK_EVENT_TYPE.updated : SPACE_TASK_EVENT_TYPE.blocked
          const outcome = statusChanged && !isTaskUnfinished(next.status) ? next.status : changeType
          const eventType = onlyScheduleChanged(current, next)
            ? SPACE_TASK_EVENT_TYPE.scheduled
            : outcome
          if (publicChanged)
            yield* taskEvent(
              updatedRow.space_id,
              updatedRow.item_id,
              eventType,
              completionResult ??
                (next.blocked && validPatch.block_reason !== undefined
                  ? validPatch.block_reason
                  : undefined) ??
                taskChangeWords(current, next),
              updatedAt,
              runId,
              completionResult === undefined ? "summary" : "result",
              validPatch.completion_result
            )
          if (stopped)
            yield* blocks.breakLoop(updatedRow.space_id, updatedRow.item_id, blockReason, updatedAt)
          if (current.text !== next.text)
            yield* renameOwnedJob(sql, taskJobId(updatedRow.item_id), next.text)

          if (status !== TASK_STATUS.open) {
            const settling = byWorker && statusChanged && finished ? runId : undefined
            yield* spaceJobs.stopTask(updatedRow.item_id, settling)
          } else if (
            !ownAttempt ||
            (current.runs_in === SPACE_TASK_RUNS_IN.chat &&
              next.runs_in === SPACE_TASK_RUNS_IN.background)
          ) {
            const rescheduled = current.next_attempt_at !== next.next_attempt_at
            if (rescheduled && next.next_attempt_at !== null && next.next_attempt_at > updatedAt)
              yield* sql`DELETE FROM automation_event_queue
                WHERE task_id = ${taskJobId(updatedRow.item_id)} AND ${freshRow(sql)}`.pipe(
                Effect.mapError((cause) =>
                  workError("storage", "Could not replace the Task's waiting wake", cause)
                )
              )
            yield* spaceJobs.queueTaskWake(
              updatedRow.item_id,
              updatedAt,
              taskWaker(runId),
              !ownAttempt && !rescheduled
            )
          }

          yield* recordVersions
          if (spent.length === 0) return yield* decodeWorkItem(updatedRow)
          const stoppedRows = yield* sql<WorkItemRow>`
            SELECT ${workItemColumns(sql)} FROM space_tasks WHERE item_id = ${updatedRow.item_id}
          `.pipe(
            Effect.mapError((cause) => workError("storage", "Could not reload the Task", cause))
          )
          return yield* decodeWorkItem(stoppedRows[0] ?? updatedRow)
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof WorkStoreError || cause instanceof TaskDirectionChanged
            ? cause
            : workError("storage", "Could not complete Space task update", cause)
        )
      )
  })

  const update: WorkStore["Service"]["update"] = (
    address,
    expectedUpdatedAt,
    patch,
    runId,
    toolCallId,
    actor
  ) =>
    updateFor(
      address,
      expectedUpdatedAt,
      patch,
      actor ?? (runId ? SPACE_TASK_CREATED_BY.worker : SPACE_TASK_CREATED_BY.user),
      runId,
      false,
      toolCallId
    )

  const stop: WorkStore["Service"]["stop"] = Effect.fn("SqliteWorkStore.stop")(
    function* (address, expectedUpdatedAt) {
      const task = yield* updateFor(
        address,
        expectedUpdatedAt,
        { status: TASK_STATUS.cancelled },
        SPACE_TASK_CREATED_BY.user
      ).pipe(
        Effect.catchTag("TaskDirectionChanged", (error) => Effect.die(error)),
        Effect.catchTag("WorkStoreError", (error) => {
          if (error.reason !== STORE_REASON.conflict) return Effect.fail(error)
          return resolveTaskItem(sql, address).pipe(
            Effect.flatMap(
              (itemId) => sql<WorkItemRow>`
        SELECT ${workItemColumns(sql)}
        FROM space_tasks
        WHERE item_id = ${itemId} AND status = 'cancelled'
        LIMIT 1
      `
            ),
            Effect.mapError((cause) =>
              cause instanceof WorkStoreError
                ? cause
                : workError("storage", "Could not reload an already stopped Task", cause)
            ),
            Effect.flatMap((rows) =>
              rows[0] === undefined ? Effect.fail(error) : decodeWorkItem(rows[0])
            )
          )
        })
      )
      return task
    }
  )

  const jobTarget = makeWorkJobTarget(sql)

  const updateFromJob = Effect.fn("SqliteWorkStore.updateFromJob")(function* (
    originAutomationId: string,
    key: string,
    expectedUpdatedAt: string,
    patch: TaskPatch,
    requestedSpaceId?: string,
    runId?: string,
    toolCallId?: string
  ) {
    const target = yield* jobTarget(originAutomationId, key, requestedSpaceId)
    return yield* updateFor(
      target,
      expectedUpdatedAt,
      patch,
      SPACE_TASK_CREATED_BY.worker,
      runId,
      true,
      toolCallId
    )
  })

  const comments = makeTaskComments({ writer, jobTarget })

  const get: WorkStore["Service"]["get"] = (address) => readTask(sql, page, address)

  return WorkStore.of({
    history: (input) =>
      writer
        .snapshot(readRecordedHistory(reader, "task", input))
        .pipe(
          Effect.mapError((cause) =>
            cause instanceof WorkStoreError
              ? cause
              : workError(
                  cause instanceof RecordedHistoryError ? cause.reason : "storage",
                  "Could not read Task history",
                  cause
                )
          )
        ),
    ...makeTaskContextReads({ writer }),
    execution: makeWorkExecution(sql),
    ...makeWorkVisibility({ writer }),
    attempts: makeWorkAttempts(sql),
    ...makeWorkDeliverySql({ writer, sessionEvents, diagnostics }),
    ...makeWorkQuestionSql({ writer, sessionEvents }),
    ...makeTaskContractSql({ writer }),
    page,
    create,
    createFromChat,
    createInChat,
    get,
    getFromJob: (originAutomationId, key, requestedSpaceId) =>
      jobTarget(originAutomationId, key, requestedSpaceId).pipe(Effect.flatMap(get)),
    update,
    ...makeInChatTaskStore({ writer, sessionEvents }),
    stop,
    comment: comments.comment,
    inferenceReview,
    updateFromJob,
    commentFromJob: comments.commentFromJob,
    ...makeWorkAttachments({ writer })
  })
}
