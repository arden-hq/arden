import type { SqlClient } from "effect/unstable/sql"
import { AUTOMATION_RUN_STATUS } from "@arden-hq/protocol/automations"
import { CHANGE_ENTRY_OUTCOME, UPDATE_WEIGHT } from "@arden-hq/protocol/chat"
import {
  CreateSpaceTaskAttachmentInputSchema,
  type CreateSpaceTaskAttachmentRequest
} from "@arden-hq/protocol/effect/spaces/work"
import { DateTime, Effect, Option, Schema } from "effect"
import {
  EVIDENCE_KIND,
  SPACE_TASK_RUNS_IN,
  type SpaceWorkPageOptions,
  WORK_PAGE_SCOPE,
  WORK_PAGE_START
} from "@arden-hq/protocol/spaces/work"
import { isActiveRunStatus } from "@arden-hq/protocol/runs"

import type { PersistenceDeps, Writer } from "./deps.js"
import type { TaskPatch } from "../work/task-patch.js"
import { ATTENTION_VERDICT, type AttentionVerdict } from "../runs/outcome-verdict.js"
import { ENDING_PURPOSE, PLACE_KIND } from "../runs/ending.js"
import { TOOL_STATUS } from "./status-sets.js"
import { actsAsPersonSql } from "./authority-sql.js"
import { addressOfRun } from "./run-context.js"
import { countsAsRun } from "./automation-rows.js"
import { decodeJson } from "./json.js"
import { decodeOpaque, encodeOpaque } from "../../lib/opaque-ref.js"
import {
  decodeWorkAttachment,
  decodeWorkComment,
  decodeWorkEvent,
  enqueueRunDelivery,
  type WorkAttachmentRow,
  type WorkCommentRow,
  workError,
  type WorkEventRow
} from "./work-records.js"
import {
  decodeWorkItem as decodeWorkItemWithSources,
  isOrdinaryChat,
  makeWorkSourceSql,
  readTaskResults,
  readWorkState,
  requireInChatHome,
  workItemColumns,
  type WorkItemRow
} from "./work-items.js"
import { deliverAttention } from "./owner-update.js"
import { doorOf, purposeOf, workerNames } from "./run-ending.js"
import { inArdenWords } from "../restart-notice.js"
import { metCriteriaWords, unmetCriteria } from "./task-contract.js"
import { mutationOperationId, readMutationReceipt } from "../tools/mutation-receipt.js"
import { pendingDecisionCards } from "./run-question-read.js"
import { planGaps } from "../todos/items.js"
import { readRunPlan, readTaskIntent, resolveTaskItem } from "./task-next-move.js"
import { readRunTaskContext, readTaskWorkerContext } from "./space-jobs.js"
import { taskOpenSql, taskUnfinishedSql } from "./task-status-sql.js"
import { type ApprovalRow, assertRunTaskAuthority, decodeRunApproval } from "./run-authority.js"
import {
  type TaskAddress,
  taskFileHref,
  TELL_LIMIT,
  TELL_TEXT_LIMIT,
  type TellOutcome,
  type WorkStore,
  WorkStoreError
} from "../work/store.js"
import { type WorkPageRecord, WorkPageRecordSchema } from "../work/task-record.js"

const NOWHERE = "No one can hear this run right now, so there is nowhere to tell. Carry on."
const OWN_CHAT = "This run's reply goes to this same chat. Write it there instead."

export const recordTell = Effect.fn("RunTell.record")(function* (
  sql: SqlClient.SqlClient,
  input: { readonly runId: string; readonly toolCallId: string; readonly text: string }
) {
  const text = input.text.trim()
  if (text === "")
    return {
      kind: "refused",
      reason: "There is nothing to tell. Say it in a sentence."
    } satisfies TellOutcome
  if (text.length > TELL_TEXT_LIMIT)
    return {
      kind: "refused",
      reason: `That is too long to tell (over ${TELL_TEXT_LIMIT} characters). Say it in one or two sentences.`
    } satisfies TellOutcome
  const known = yield* sql<{ readonly n: number; readonly place: string | null }>`
    SELECT json_extract(payload, '$.tell.n') AS n,
           COALESCE(json_extract(payload, '$.sessionId'), json_extract(payload, '$.destinationSessionId')) AS place
    FROM automation_deliveries
    WHERE json_extract(payload, '$.tell.runId') = ${input.runId}
      AND json_extract(payload, '$.tell.toolCallId') = ${input.toolCallId}
    LIMIT 1`
  if (known[0] !== undefined)
    return {
      kind: "again",
      n: known[0].n,
      chatId: known[0].place ?? undefined
    } satisfies TellOutcome
  const address = yield* addressOfRun(sql, input.runId)
  if (address === undefined) return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
  const { place, agent, source } = address
  const { context, owner } = address.reply
  if (place.kind === PLACE_KIND.own)
    return { kind: "refused", reason: OWN_CHAT } satisfies TellOutcome
  if (place.kind !== PLACE_KIND.chat && place.kind !== PLACE_KIND.parent)
    return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
  const count =
    (yield* sql<{ readonly count: number }>`
      SELECT count(*) AS count FROM automation_deliveries
      WHERE json_extract(payload, '$.tell.runId') = ${input.runId}`)[0]?.count ?? 0
  if (count >= TELL_LIMIT)
    return {
      kind: "refused",
      reason: `You have already told ${TELL_LIMIT} things in this run. Put the rest in your final reply.`
    } satisfies TellOutcome
  const n = count + 1
  const now = DateTime.formatIso(yield* DateTime.now)
  const key = `tell:${input.runId}:${n}`
  const tell = { runId: input.runId, toolCallId: input.toolCallId, n }
  if (place.kind === PLACE_KIND.parent) {
    if (context === undefined || agent === undefined)
      return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
    yield* enqueueRunDelivery({
      sql,
      eventId: key,
      subject: `${workerNames[agent.mode]} update`,
      body: text,
      payload: {
        kind: "result",
        sessionId: place.sessionId,
        context,
        runIds: [input.runId],
        questionId: null,
        progress: true,
        tell
      },
      now
    })
    return { kind: "told", n, left: TELL_LIMIT - n, chatId: place.sessionId } satisfies TellOutcome
  }
  if (context === undefined || owner === undefined)
    return { kind: "refused", reason: NOWHERE } satisfies TellOutcome
  const purpose = yield* purposeOf(sql, address.owner)
  const verdict: AttentionVerdict =
    purpose === ENDING_PURPOSE.system
      ? { kind: ATTENTION_VERDICT.digest }
      : { kind: ATTENTION_VERDICT.interrupt, urgency: UPDATE_WEIGHT.news }
  yield* deliverAttention({
    sql,
    verdict,
    occurrenceKey: key,
    source: { kind: "tell", runId: input.runId, n },
    sourceRunId: input.runId,
    sourceSessionRef: source.source_ref,
    destination: place.row,
    line: text,
    door: yield* doorOf(sql, owner, source, context),
    event: "told",
    occurredAt: now,
    tell
  })
  return { kind: "told", n, left: TELL_LIMIT - n, chatId: place.sessionId } satisfies TellOutcome
})

export const makeTaskContextReads = ({
  writer
}: Pick<PersistenceDeps, "writer">): Pick<
  WorkStore["Service"],
  "continuationContext" | "taskContext" | "taskIntent" | "tell"
> => {
  const sql = writer.sql
  return {
    continuationContext: (runId) =>
      readRunTaskContext(sql, runId).pipe(
        Effect.mapError((cause) => workError("storage", "Could not read Task continuation", cause))
      ),
    taskContext: (itemId) =>
      readTaskWorkerContext(sql, itemId).pipe(
        Effect.mapError((cause) => workError("storage", "Could not read Task context", cause))
      ),
    taskIntent: (itemId) =>
      readTaskIntent(sql, itemId).pipe(
        Effect.mapError((cause) => workError("storage", "Could not read the Task's request", cause))
      ),
    tell: (input) =>
      writer
        .transact(recordTell(sql, input))
        .pipe(Effect.mapError((cause) => workError("storage", "Could not record the tell", cause)))
  }
}

interface CompletionReport {
  readonly result: string
  readonly evidence: ReadonlyArray<string>
  readonly gaps: ReadonlyArray<string>
}

const completionReportText = (report: CompletionReport): string =>
  [
    report.result,
    ...section("Evidence", report.evidence),
    ...section("Still open", report.gaps)
  ].join("\n\n")

const section = (heading: string, lines: ReadonlyArray<string>) =>
  lines.length === 0
    ? []
    : [`${heading}:\n${lines.map((line) => `- ${line.replace(/\n/g, "\n  ")}`).join("\n")}`]

const ResultSchema = Schema.Struct({
  is_error: Schema.optionalKey(Schema.Boolean),
  host: Schema.optionalKey(Schema.Record(Schema.String, Schema.Json))
})

export const verifyTaskCompletion = Effect.fn("Work.verifyCompletion")(
  function* (options: {
    readonly sql: SqlClient.SqlClient
    readonly itemId: string
    readonly runId: string | undefined
    readonly patch: TaskPatch
  }) {
    const { sql, itemId, runId, patch } = options
    if (!patch.completion_result || !patch.completion_evidence?.length) {
      return yield* workError(
        "invalid",
        "Completion needs completion_result and completion_evidence. Save the full report with task_save_result, or cite a confirmed write that fulfills the requested outcome."
      )
    }
    const unmet = yield* unmetCriteria(sql, itemId)
    if (unmet.length > 0)
      return yield* workError(
        "invalid",
        [
          `Not done: ${unmet.length === 1 ? "this done-when criterion has" : `these ${unmet.length} done-when criteria have`} no recorded evidence:`,
          ...unmet.map((line) => `- L${line.line_id}: ${JSON.stringify(line.text)}`),
          "Meet each with task_criterion_met (a tool call of this Task's runs, a file, a saved result or a fetched link), or keep the Task open. Only the owner changes the criteria."
        ].join("\n")
      )
    const labels = yield* Effect.forEach(
      patch.completion_evidence,
      Effect.fn(function* (evidence) {
        if (evidence.kind === EVIDENCE_KIND.attachment) {
          const rows = yield* sql<{ readonly name: string }>`SELECT name FROM space_task_attachments
        WHERE attachment_id = ${evidence.attachment_id} AND item_id = ${itemId}
          AND size > 0 AND length(data) = size`
          if (!rows[0])
            return yield* workError(
              "invalid",
              "The result file is missing or belongs to another Task. Save this Task's complete report before marking it done."
            )
          const label = `${evidence.description} — ${rows[0].name}`
            .replace(/[\\[\]]/g, "\\$&")
            .replace(/[\r\n]+/g, " ")
          return `[${label}](${taskFileHref(itemId, evidence.attachment_id)})`
        }
        if (runId === undefined)
          return yield* workError("invalid", "Tool evidence requires the current Run.")
        const rows = yield* sql<{
          readonly status: string
          readonly changes_state: number
          readonly result_json: string | null
        }>`
      SELECT status, changes_state, result_json FROM tool_calls
      WHERE run_id = ${runId} AND tool_call_id = ${evidence.tool_call_id}`
        const row = rows[0]
        if (
          !row ||
          row.status !== TOOL_STATUS.completed ||
          !row.changes_state ||
          row.result_json === null
        ) {
          return yield* workError(
            "invalid",
            "Completion evidence must identify a confirmed write in this Run. A read or unfinished call does not prove delivery."
          )
        }
        const result = yield* decodeJson(ResultSchema, row.result_json).pipe(
          Effect.mapError((cause) =>
            workError("storage", "Could not read completion evidence", cause)
          )
        )
        const receipt = readMutationReceipt(result.host)
        const operationId = mutationOperationId({ runId, toolCallId: evidence.tool_call_id })
        if (
          result.is_error ||
          !receipt ||
          receipt.outcome === CHANGE_ENTRY_OUTCOME.unknown ||
          receipt.operation_id !== operationId ||
          receipt.receipt_ref !== operationId
        ) {
          return yield* workError(
            "invalid",
            "That write failed or its outcome is unconfirmed. Preserve the draft with task_save_result; keep the Task open if the requested publication is still missing."
          )
        }
        return evidence.description
      })
    )
    if (runId !== undefined) {
      const failed = yield* sql`SELECT 1 FROM tool_calls WHERE run_id = ${runId}
      AND changes_state = 1 AND status = 'completed' AND json_extract(result_json, '$.is_error') = 1
      AND tool_name NOT IN ('space_task_update', 'task_update', 'task_wait', 'task_finish') LIMIT 1`
      if (failed.length > 0 && !patch.completion_note) {
        return yield* workError(
          "invalid",
          "A write failed during this Run. Supply a brief completion_note explaining its recovery or why it was optional. If required publication remains missing, keep the Task open and save the draft."
        )
      }
    }
    const plan = runId === undefined ? undefined : yield* readRunPlan(sql, runId)
    const criteria = yield* metCriteriaWords(sql, itemId)
    return completionReportText({
      result: patch.completion_result,
      evidence: [
        ...labels,
        ...criteria,
        ...(patch.completion_note === undefined ? [] : [patch.completion_note])
      ],
      gaps: planGaps(plan ?? [])
    })
  },
  Effect.mapError((cause) =>
    cause instanceof WorkStoreError
      ? cause
      : workError("storage", "Could not verify Task completion", cause)
  )
)

interface WorkAttachmentContentRow extends WorkAttachmentRow {
  readonly data: Uint8Array
}

export const makeWorkAttachments = ({
  writer
}: {
  readonly writer: Writer
}): Pick<WorkStore["Service"], "createAttachment" | "attachment"> => {
  const sql = writer.sql
  const createAttachment = Effect.fn("SqliteWorkStore.createAttachment")(function* (
    address: TaskAddress,
    input: CreateSpaceTaskAttachmentRequest,
    runId?: string
  ) {
    const validInput = yield* Schema.decodeUnknownEffect(
      Schema.toType(CreateSpaceTaskAttachmentInputSchema)
    )(input).pipe(
      Effect.mapError((cause) => workError("invalid", "Invalid Space task attachment", cause))
    )
    const data = Uint8Array.from(validInput.data)

    return yield* writer
      .transact(
        Effect.gen(function* () {
          const createdAt = DateTime.formatIso(yield* DateTime.now)
          const itemId = yield* resolveTaskItem(sql, address)
          const tasks = yield* sql<{ readonly item_id: string; readonly space_id: string | null }>`
        SELECT item_id, space_id FROM space_tasks WHERE item_id = ${itemId}
      `
          const task = tasks[0]
          if (task === undefined) return yield* workError("not_found", "Space task not found")

          if (runId !== undefined) {
            yield* assertRunTaskAuthority(sql, runId, task.item_id)
            const permitted = yield* sql`
          SELECT 1 FROM chat_runs WHERE run_id = ${runId}
            AND (${actsAsPersonSql(sql, sql`authority_json`)}
              OR json_extract(authority_json, '$.owns.space_id') = ${task.space_id}
              OR json_extract(authority_json, '$.owns.task_item_id') = ${task.item_id})
            AND NOT EXISTS (SELECT 1 FROM json_each(metadata_json, '$.run_policy.capabilities')
              WHERE value IN ('read_only', 'none'))
        `
            if (permitted.length === 0) {
              return yield* workError("conflict", "This Run cannot save a report on that Task")
            }
            const existing = yield* sql<WorkAttachmentRow>`
          SELECT attachment_id, space_id, item_id, name, media_type, size, created_by, created_at
          FROM space_task_attachments
          WHERE item_id = ${task.item_id} AND name = ${validInput.name}
            AND media_type = ${validInput.media_type} AND data = ${data} AND created_by = 'worker'
          ORDER BY attachment_id LIMIT 1
        `
            if (existing[0] !== undefined) {
              return yield* decodeWorkAttachment(existing[0])
            }
          }

          const rows = yield* sql<WorkAttachmentRow>`
        INSERT INTO space_task_attachments (
          space_id, item_id, name, media_type, data, size, created_by, created_at
        ) VALUES (
          ${task.space_id}, ${task.item_id}, ${validInput.name}, ${validInput.media_type},
          ${data}, ${data.byteLength}, ${runId === undefined ? "user" : "worker"}, ${createdAt}
        )
        RETURNING attachment_id, space_id, item_id, name, media_type, size, created_by, created_at
      `
          const row = rows[0]
          if (row === undefined)
            return yield* workError("storage", "Space task attachment insert returned no row")
          return yield* decodeWorkAttachment(row)
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof WorkStoreError
            ? cause
            : workError("storage", "Could not save the Task attachment", cause)
        )
      )
  })

  const attachment: WorkStore["Service"]["attachment"] = Effect.fn("SqliteWorkStore.attachment")(
    function* (attachmentId) {
      const validAttachmentId = yield* Schema.decodeUnknownEffect(
        Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))
      )(attachmentId).pipe(
        Effect.mapError((cause) =>
          workError("invalid", "Attachment id must be a positive integer", cause)
        )
      )
      const rows = yield* sql<WorkAttachmentContentRow>`
      SELECT attachment.attachment_id, attachment.space_id, attachment.item_id,
             attachment.name, attachment.media_type, attachment.data, attachment.size,
             attachment.created_by, attachment.created_at
      FROM space_task_attachments AS attachment
      JOIN space_tasks AS item
        ON item.item_id = attachment.item_id AND item.space_id IS attachment.space_id
      LEFT JOIN spaces AS space ON space.space_id = item.space_id
      WHERE attachment.attachment_id = ${validAttachmentId}
        AND (item.space_id IS NULL OR space.archived_at IS NULL)
      LIMIT 1
    `.pipe(
        Effect.mapError((cause) =>
          workError("storage", "Could not load Space task attachment", cause)
        )
      )
      const row = rows[0]
      if (row === undefined) return null
      const { data, ...metadataRow } = row
      return { metadata: yield* decodeWorkAttachment(metadataRow), data: Uint8Array.from(data) }
    }
  )
  return { createAttachment, attachment }
}

export const makeWorkVisibility = ({
  writer
}: {
  readonly writer: Writer
}): Pick<WorkStore["Service"], "moveToChat" | "acknowledgeResult"> => {
  const sql = writer.sql
  const activeTask = Effect.fn("WorkVisibility.activeTask")(function* (itemId: string) {
    const rows = yield* sql`
      SELECT 1 FROM space_tasks AS item LEFT JOIN spaces AS space ON space.space_id = item.space_id
      WHERE item.item_id = ${itemId}
        AND (item.space_id IS NULL OR space.archived_at IS NULL)
    `
    if (!rows[0]) return yield* workError("not_found", "Task not found")
  })
  const failure = (cause: unknown) =>
    cause instanceof WorkStoreError
      ? cause
      : workError("storage", "Could not update Task visibility", cause)

  const moveToChat: WorkStore["Service"]["moveToChat"] = Effect.fn("Work.moveToChat")(
    function* (request) {
      const valid = yield* Schema.decodeUnknownEffect(
        Schema.Struct({ itemId: Schema.NonEmptyString, sessionId: Schema.NonEmptyString })
      )(request).pipe(
        Effect.mapError((cause) => workError("invalid", "Invalid Task move request", cause))
      )
      yield* writer
        .transact(
          Effect.gen(function* () {
            yield* activeTask(valid.itemId)
            if (!(yield* isOrdinaryChat(sql, valid.sessionId)))
              return yield* workError(
                "invalid",
                "Move it to an ordinary chat; a Space's own chat, an Automation's or an agent's cannot hold a Task"
              )
            const task = (yield* sql<{
              readonly home_session_id: string | null
              readonly space_id: string | null
              readonly stable_key: string
              readonly runs_in: string
              readonly unfinished: number
            }>`SELECT home_session_id, space_id, stable_key, runs_in,
                ${taskUnfinishedSql()} AS unfinished
              FROM space_tasks WHERE item_id = ${valid.itemId}`)[0]
            if (task === undefined) return yield* workError("not_found", "Task not found")
            if (task.home_session_id === valid.sessionId) return
            if (task.runs_in === SPACE_TASK_RUNS_IN.chat && task.unfinished === 1)
              yield* requireInChatHome(sql, { sessionId: valid.sessionId, itemId: valid.itemId })
            if (task.space_id === null) {
              const taken = yield* sql`SELECT 1 FROM space_tasks
                WHERE space_id IS NULL AND home_session_id = ${valid.sessionId}
                  AND stable_key = ${task.stable_key} AND item_id <> ${valid.itemId}`
              if (taken.length > 0)
                return yield* workError(
                  "conflict",
                  "That chat already has a Task with this name. Rename one first"
                )
            }
            yield* sql`UPDATE space_tasks
              SET home_session_id = ${valid.sessionId},
                updated_at = MAX(updated_at, ${DateTime.formatIso(yield* DateTime.now)})
              WHERE item_id = ${valid.itemId}`
          })
        )
        .pipe(Effect.mapError(failure))
    }
  )

  const acknowledgeResult: WorkStore["Service"]["acknowledgeResult"] = Effect.fn(
    "Work.acknowledgeResult"
  )(function* (request) {
    const valid = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        itemId: Schema.NonEmptyString,
        resultKey: Schema.NonEmptyString
      })
    )(request).pipe(
      Effect.mapError((cause) => workError("invalid", "Invalid result-read request", cause))
    )
    yield* writer
      .transact(
        Effect.gen(function* () {
          yield* activeTask(valid.itemId)
          const result = (yield* readTaskResults(sql, [valid.itemId]))[0]
          if (result === undefined || result.result_key !== valid.resultKey || !result.unseen)
            return
          yield* sql`INSERT INTO space_task_result_reads(item_id, result_key, read_at)
        VALUES (${valid.itemId}, ${valid.resultKey}, ${DateTime.formatIso(yield* DateTime.now)})
        ON CONFLICT(item_id) DO UPDATE SET result_key = excluded.result_key, read_at = excluded.read_at`
        })
      )
      .pipe(Effect.mapError(failure))
  })
  return { moveToChat, acknowledgeResult }
}

const readTaskApprovals = Effect.fn("readTaskApprovals")(function* (
  sql: SqlClient.SqlClient,
  itemIds: ReadonlyArray<string>
) {
  if (itemIds.length === 0) return []
  const rows = yield* sql<ApprovalRow & { readonly item_id: string }>`
    SELECT task.item_id, approval.destination_session_id, approval.work_json, approval.run_id, approval.session_id, approval.tool_call_id,
           approval.tool_name, approval.action, approval.scope, approval.preview,
           approval.diff, approval.requested_at, approval.kind, approval.payload_json,
           approval.source
    FROM space_tasks AS task
    JOIN chat_runs AS run ON json_extract(run.metadata_json, '$.run_context.task.item_id') = task.item_id
      AND json_extract(run.metadata_json, '$.run_context.task.generation') = task.generation
    JOIN (${pendingDecisionCards(sql)}) AS approval ON approval.run_id = run.run_id
    WHERE task.item_id IN ${sql.in(itemIds)} AND ${taskOpenSql("task")}
    ORDER BY approval.requested_at, approval.run_id, approval.tool_call_id
  `.pipe(Effect.mapError((cause) => workError("storage", "Could not read Task approvals", cause)))
  return yield* Effect.forEach(rows, (row) =>
    decodeRunApproval(row).pipe(
      Effect.map((approval) => ({ ...approval, item_id: row.item_id })),
      Effect.mapError((cause) => workError("storage", "Stored Task approval is corrupt", cause))
    )
  )
})

interface WorkRunRow {
  readonly attempt_count: number
  readonly item_id: string
  readonly session_id: string
  readonly run_id: number
  readonly chat_run_id: string | null
  readonly started_at: string | null
  readonly ended_at: string | null
  readonly status: string | null
  readonly chat_status: string | null
  readonly chat_ended_at: string | null
  readonly result: string | null
  readonly error: string | null
}

interface WorkCursor {
  readonly updatedAt: string
  readonly itemId: string
}

const WorkCursorSchema = Schema.Struct({
  updatedAt: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
  itemId: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256))
})

const WORK_PAGE_EVENT_WINDOW = 12

const encodeWorkCursor = (row: WorkItemRow): string =>
  encodeOpaque({
    updatedAt: row.updated_at,
    itemId: row.item_id
  } satisfies WorkCursor)

const decodeWorkCursor = Effect.fn("SqliteWorkStore.decodeWorkCursor")(function* (
  value: string | undefined
) {
  if (value === undefined) return null
  const decoded = decodeOpaque(WorkCursorSchema, value)
  if (Option.isNone(decoded)) return yield* workError("invalid", "Invalid Work page cursor")
  return decoded.value
})

export const makeWorkPage = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): ((
  options: SpaceWorkPageOptions
) => Effect.Effect<WorkPageRecord, WorkStoreError, never>) => {
  const sql = reader
  const sources = makeWorkSourceSql(sql)
  return Effect.fn("SqliteWorkStore.page")(function* (options: SpaceWorkPageOptions) {
    const limit = options.limit
    const cursor = yield* decodeWorkCursor(
      options.start.kind === WORK_PAGE_START.after ? options.start.cursor : undefined
    )
    const scope = options.scope
    const targetItemId =
      options.start.kind === WORK_PAGE_START.with_item ? options.start.item_id : undefined
    const spaceId = scope.kind === WORK_PAGE_SCOPE.space ? scope.space_id : undefined
    const sessionId =
      scope.kind === WORK_PAGE_SCOPE.chat || scope.kind === WORK_PAGE_SCOPE.turn
        ? scope.session_id
        : undefined
    const itemId = scope.kind === WORK_PAGE_SCOPE.item ? scope.item_id : undefined
    return yield* writer
      .snapshot(
        Effect.gen(function* () {
          const clauses = [sql`(item.space_id IS NULL OR space.archived_at IS NULL)`]
          if (itemId !== undefined) clauses.push(sql`item.item_id = ${itemId}`)
          if (spaceId !== undefined) clauses.push(sql`item.space_id = ${spaceId}`)
          if (sessionId !== undefined) clauses.push(sql`item.home_session_id = ${sessionId}`)
          if (scope.kind === WORK_PAGE_SCOPE.turn)
            clauses.push(sql`(
        SELECT json_extract(source.source, '$.turn_id') FROM space_task_sources AS source
        WHERE source.item_id = item.item_id AND json_extract(source.source, '$.kind') = 'chat'
          AND json_extract(source.source, '$.session_id') = ${scope.session_id}
        ORDER BY source.created_at, source.source_key LIMIT 1
      ) = ${scope.turn_id}`)
          if (cursor !== null) {
            clauses.push(sql`(
          item.updated_at < ${cursor.updatedAt}
          OR (item.updated_at = ${cursor.updatedAt} AND item.item_id < ${cursor.itemId})
        )`)
          }
          const pageRows = yield* sql<WorkItemRow>`
        SELECT ${workItemColumns(sql, "item")}
        FROM space_tasks AS item
        LEFT JOIN spaces AS space ON space.space_id = item.space_id
        WHERE ${sql.and(clauses)}
        ORDER BY item.updated_at DESC, item.item_id DESC
        LIMIT ${limit + 1}
      `.pipe(
            Effect.mapError((cause) =>
              workError("storage", "Could not load Space work items", cause)
            )
          )

          const visibleRows = pageRows.slice(0, limit)
          const lastVisible = visibleRows.at(-1)
          const targetRows =
            targetItemId === undefined || visibleRows.some((row) => row.item_id === targetItemId)
              ? []
              : yield* sql<WorkItemRow>`
          SELECT ${workItemColumns(sql, "item")}
          FROM space_tasks AS item
          LEFT JOIN spaces AS space ON space.space_id = item.space_id
          WHERE (item.space_id IS NULL OR space.archived_at IS NULL)
            AND item.item_id = ${targetItemId}
            AND (${spaceId ?? null} IS NULL OR item.space_id = ${spaceId ?? null})
            AND (${sessionId === undefined ? 1 : 0} = 1
              OR item.home_session_id = ${sessionId ?? null})
          LIMIT 1
        `.pipe(
                  Effect.mapError((cause) =>
                    workError("storage", "Could not load the targeted Space work item", cause)
                  )
                )
          const selectedRows = [...visibleRows, ...targetRows]
          const itemIds = selectedRows.map((row) => row.item_id)

          const commentRows =
            itemIds.length === 0
              ? []
              : yield* sql<WorkCommentRow>`
          SELECT comment_id, space_id, item_id, author, body, created_at, kind
          FROM space_task_comments
          WHERE item_id IN ${sql.in(itemIds)}
          ORDER BY created_at ASC, comment_id ASC
        `.pipe(
                  Effect.mapError((cause) =>
                    workError("storage", "Could not load Space work comments", cause)
                  )
                )

          const eventRows =
            itemIds.length === 0
              ? []
              : yield* sql<WorkEventRow>`
          SELECT event_id, space_id, item_id, run_ref, event_type, summary, content_kind,
                 source_refs, created_at
          FROM (
            SELECT event_id, space_id, item_id, run_ref, event_type, summary, content_kind,
                   source_refs, created_at,
                   ROW_NUMBER() OVER (
                     PARTITION BY item_id
                     ORDER BY created_at DESC, event_id DESC
                   ) AS recency
            FROM space_task_events
            WHERE item_id IN ${sql.in(itemIds)}
          )
          WHERE ${itemId ?? null} IS NOT NULL OR recency <= ${WORK_PAGE_EVENT_WINDOW}
          ORDER BY created_at ASC, event_id ASC
        `.pipe(
                  Effect.mapError((cause) =>
                    workError("storage", "Could not load Space work events", cause)
                  )
                )

          const attachmentRows =
            itemIds.length === 0
              ? []
              : yield* sql<WorkAttachmentRow>`
          SELECT attachment_id, space_id, item_id, name, media_type, size,
                 created_by, created_at
          FROM space_task_attachments
          WHERE item_id IN ${sql.in(itemIds)}
          ORDER BY created_at DESC, attachment_id DESC
        `.pipe(
                  Effect.mapError((cause) =>
                    workError("storage", "Could not load Space work attachments", cause)
                  )
                )

          const runRows =
            itemIds.length === 0
              ? []
              : yield* sql<WorkRunRow>`
          SELECT item.item_id, latest.chat_session_id AS session_id, latest.id AS run_id, latest.chat_run_id,
                 latest.started_at, latest.ended_at, latest.status,
                 chat.status AS chat_status, chat.ended_at AS chat_ended_at,
                 latest.result, latest.error,
                 (SELECT COUNT(*) FROM automation_runs AS attempt WHERE attempt.item_id = item.item_id
                   AND ${countsAsRun(sql, sql`attempt`)}) AS attempt_count
          FROM space_tasks AS item
          JOIN automation_runs AS latest
            ON latest.id = (
              SELECT run.id
              FROM automation_runs AS run
              WHERE run.item_id = item.item_id AND ${countsAsRun(sql, sql`run`)}
              ORDER BY run.id DESC
              LIMIT 1
            )
          LEFT JOIN chat_runs AS chat ON chat.run_id = latest.chat_run_id
          WHERE item.item_id IN ${sql.in(itemIds)}
            AND latest.chat_session_id IS NOT NULL AND latest.chat_run_id IS NOT NULL
          ORDER BY item.updated_at DESC, item.item_id DESC
        `.pipe(
                  Effect.mapError((cause) =>
                    workError("storage", "Could not load Space task runs", cause)
                  )
                )

          const activity = yield* readWorkState(sql, itemIds)
          const sourceMap = yield* sources.read(itemIds)
          const items = yield* Effect.forEach(selectedRows, (row) =>
            decodeWorkItemWithSources(
              row,
              sourceMap.get(row.item_id) ?? [],
              activity.get(row.item_id)
            )
          )
          const events = yield* Effect.forEach(eventRows, decodeWorkEvent)
          const comments = yield* Effect.forEach(commentRows, decodeWorkComment)
          const attachments = yield* Effect.forEach(attachmentRows, decodeWorkAttachment)
          const runs = runRows.map((row) => {
            const running = isActiveRunStatus(row.chat_status)
            return {
              attempt_count: row.attempt_count,
              item_id: row.item_id,
              session_id: row.session_id,
              running,
              run_id: row.run_id,
              chat_run_id: row.chat_run_id,
              started_at: row.started_at,
              ended_at: running ? null : (row.chat_ended_at ?? row.ended_at),
              result: inArdenWords(
                row.status === AUTOMATION_RUN_STATUS.failed ||
                  row.status === AUTOMATION_RUN_STATUS.interrupted
                  ? row.error
                  : row.result
              )
            }
          })

          return yield* Schema.decodeUnknownEffect(WorkPageRecordSchema)({
            items,
            events,
            comments,
            attachments,
            runs,
            results: yield* readTaskResults(sql, itemIds),
            approvals: yield* readTaskApprovals(sql, itemIds),
            next_cursor:
              pageRows.length > limit && lastVisible !== undefined
                ? encodeWorkCursor(lastVisible)
                : null
          }).pipe(
            Effect.mapError((cause) => workError("storage", "Stored Space work is corrupt", cause))
          )
        })
      )
      .pipe(
        Effect.mapError((cause) =>
          cause instanceof WorkStoreError
            ? cause
            : workError("storage", "Could not complete Space work read", cause)
        )
      )
  })
}
