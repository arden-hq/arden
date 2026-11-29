import type { Row } from "effect/unstable/sql/SqlConnection"
import type { SqlClient, Statement } from "effect/unstable/sql"
import { Effect, Schema } from "effect"
import { EvidenceSourceRefSchema } from "@arden-hq/protocol/effect/spaces/work"
import { SPACE_TASK_OWNER, TASK_STATUS } from "@arden-hq/protocol/spaces/work"
import { parseJsonText } from "@arden-hq/protocol/common"
import { sha256Hex } from "@arden-hq/std/hash"

import type { TaskRow } from "./space-row.js"
import { DELIVERY_OUTBOX, notifyDeliveryAfterCommit } from "../../runtime/delivery-scheduler.js"
import { RUN_DELIVERY_KIND, type RunDeliveryPayload } from "../deliveries/model.js"
import { WorkStoreError } from "../work/store.js"
import { activeRunStatusList } from "./status-sets.js"
import { decodeJson } from "./json.js"
import { inArdenWords } from "../restart-notice.js"
import { iso } from "../../runtime/clock.js"
import { takesAnswersMidRunSql } from "./authority-sql.js"
import { taskOpenSql } from "./task-status-sql.js"
import {
  TaskAttachmentRecordSchema,
  TaskCommentRecordSchema,
  TaskEventRecordSchema
} from "../work/task-record.js"
import { userContent } from "../transcript/user-content.js"

export const taskHasHold = (
  sql: SqlClient.SqlClient,
  task: Statement.Fragment
): Statement.Fragment => sql`EXISTS (
  SELECT 1 FROM space_task_holds AS hold
  WHERE hold.item_id = ${task}.item_id AND hold.task_generation = ${task}.generation
    AND ${task}.status = 'open' AND ${task}.blocked = 1
)`

export const taskConversationSql = (
  sql: SqlClient.SqlClient,
  itemId: Statement.Fragment
): Statement.Fragment => sql`(
  SELECT COALESCE(
    (SELECT home.session_id FROM sessions AS home
      WHERE home.session_id = conversation_task.home_session_id AND home.archived_at IS NULL),
    conversation.session_id, conversation_task.home_session_id)
  FROM space_tasks AS conversation_task
  LEFT JOIN space_conversations AS conversation ON conversation.space_id = conversation_task.space_id
  WHERE conversation_task.item_id = ${itemId}
)`

export interface WorkCommentRow {
  readonly comment_id: number
  readonly space_id: string | null
  readonly item_id: string
  readonly author: string
  readonly body: string
  readonly created_at: string
  readonly kind: string
}

export interface WorkEventRow {
  readonly event_id: number
  readonly space_id: string | null
  readonly item_id: string
  readonly run_ref: string | null
  readonly event_type: string
  readonly summary: string
  readonly content_kind: string
  readonly source_refs: string
  readonly created_at: string
}

export interface WorkAttachmentRow {
  readonly attachment_id: number
  readonly space_id: string | null
  readonly item_id: string
  readonly name: string
  readonly media_type: string
  readonly size: number
  readonly created_by: string
  readonly created_at: string
}

const evidenceSourceRefsSchema = Schema.Array(EvidenceSourceRefSchema)

export const workError = (
  reason: "invalid" | "not_found" | "conflict" | "storage",
  message: string,
  cause?: unknown
): WorkStoreError =>
  new WorkStoreError({
    reason,
    message,
    ...(cause === undefined ? {} : { cause })
  })

export const decodeWorkAttachment = Effect.fn("SqliteWorkStore.decodeWorkAttachment")(function* (
  row: WorkAttachmentRow
) {
  return yield* Schema.decodeUnknownEffect(TaskAttachmentRecordSchema)(row).pipe(
    Effect.mapError((cause) =>
      workError("storage", "Stored Space work attachment is corrupt", cause)
    )
  )
})

export const decodeWorkEvent = Effect.fn("SqliteWorkStore.decodeWorkEvent")(function* (
  row: WorkEventRow
) {
  const source_refs = yield* decodeJson(evidenceSourceRefsSchema, row.source_refs).pipe(
    Effect.mapError((cause) =>
      workError("storage", "Stored Space task event evidence is corrupt", cause)
    )
  )
  const { summary, content_kind, ...event } = row
  return yield* Schema.decodeUnknownEffect(TaskEventRecordSchema)({
    ...event,
    source_refs,
    content: { kind: content_kind, text: inArdenWords(summary) }
  }).pipe(
    Effect.mapError((cause) => workError("storage", "Stored Space task event is corrupt", cause))
  )
})

export const decodeWorkComment = Effect.fn("SqliteWorkStore.decodeWorkComment")(function* (
  row: WorkCommentRow
) {
  return yield* Schema.decodeUnknownEffect(TaskCommentRecordSchema)(row).pipe(
    Effect.mapError((cause) => workError("storage", "Stored Space work comment is corrupt", cause))
  )
})

export const taskIsLive = (task: TaskRow): boolean =>
  task.status === TASK_STATUS.open && task.held === 0

export const taskStands = (task: TaskRow): boolean =>
  taskIsLive(task) && task.owner === SPACE_TASK_OWNER.worker && task.space_archived_at === null

export const taskMayWake = (task: TaskRow): boolean => taskStands(task) && task.blocked === 0

export const taskStandsSql = (sql: SqlClient.SqlClient, alias: string): Statement.Fragment => {
  const task = sql.literal(alias)
  return sql`(${taskOpenSql(alias)}
    AND ${task}.owner = 'worker' AND NOT ${taskHasHold(sql, task)}
    AND (${task}.space_id IS NULL OR NOT EXISTS (SELECT 1 FROM spaces AS owning
      WHERE owning.space_id = ${task}.space_id AND owning.archived_at IS NOT NULL)))`
}

export const taskMayWakeSql = (sql: SqlClient.SqlClient, alias: string): Statement.Fragment =>
  sql`(${taskStandsSql(sql, alias)} AND ${sql.literal(alias)}.blocked = 0)`

export const unroutableSummary =
  "A worker result could not be delivered because no visible parent conversation remains."

const TURN_DELIVERY_KINDS: ReadonlyArray<RunDeliveryPayload["kind"]> = [
  "answer",
  "result",
  "thread",
  "connection",
  "update"
]

export const turnDeliveryKindSql = (
  sql: SqlClient.SqlClient,
  payload: Statement.Fragment
): Statement.Statement<Row> =>
  sql`json_extract(${payload}, '$.kind') IN ${sql.in(TURN_DELIVERY_KINDS)}`

export const deliverySourceSql = (
  sql: SqlClient.SqlClient,
  payload: Statement.Fragment
): Statement.Statement<Row> =>
  sql`COALESCE(json_extract(${payload}, '$.runIds[0]'), json_extract(${payload}, '$.source.runId'),
    json_extract(${payload}, '$.source.key'))`

export const childAgentResult = (
  sql: SqlClient.SqlClient,
  payload: string | Statement.Fragment
): Statement.Statement<Row> => sql`
  json_extract(${payload}, '$.kind') = 'result'
  AND EXISTS (SELECT 1 FROM chat_runs AS child_run
    JOIN sessions AS child ON child.session_id = child_run.session_id
    WHERE child_run.run_id = json_extract(${payload}, '$.runIds[0]')
      AND child.session_type = 'agent'
      AND child.parent_session_id = json_extract(${payload}, '$.sessionId'))`

const SIBLING_HOLD_MS = 10 * 60_000

export const awaitsSiblingAgents = (
  sql: SqlClient.SqlClient,
  payload: string | Statement.Fragment,
  createdAt: string | Statement.Fragment,
  now: string
): Statement.Statement<Row> => sql`
  (${childAgentResult(sql, payload)})
  AND ${createdAt} > ${iso(Date.parse(now) - SIBLING_HOLD_MS)}
  AND EXISTS (SELECT 1 FROM sessions AS sibling
    JOIN chat_runs AS sibling_run ON sibling_run.session_id = sibling.session_id
    WHERE sibling.parent_session_id = json_extract(${payload}, '$.sessionId')
      AND sibling.session_type = 'agent'
      AND sibling.archived_at IS NULL
      AND sibling_run.status IN ${activeRunStatusList}
      AND sibling_run.run_id <> json_extract(${payload}, '$.runIds[0]'))`

const answerToAskingRun = (
  sql: SqlClient.SqlClient,
  payload: string | Statement.Fragment,
  runId: Statement.Fragment
) => sql`
  json_extract(${payload}, '$.kind') = 'answer'
  AND ${runId} = json_extract(${payload}, '$.runIds[0]')
  AND EXISTS (SELECT 1 FROM chat_runs AS asking
    JOIN sessions AS asking_chat ON asking_chat.session_id = asking.session_id
    WHERE asking.run_id = ${runId}
      AND (json_extract(${payload}, '$.timeout') = 1 OR ${takesAnswersMidRunSql(sql, sql`asking.authority_json`, sql`asking_chat.session_type = 'agent'`)}))`

export const steersRun = (
  sql: SqlClient.SqlClient,
  payload: string | Statement.Fragment,
  runId: Statement.Fragment
): Statement.Statement<Row> =>
  sql`(${childAgentResult(sql, payload)}) OR (${answerToAskingRun(sql, payload, runId)})`

export const threadDeliveryOwner = Effect.fn("WorkDeliveries.threadOwner")(function* (
  sql: SqlClient.SqlClient,
  payload: Extract<RunDeliveryPayload, { readonly kind: "thread" }>
) {
  const rows = yield* sql<{
    readonly source_ref: string
    readonly source_name: string | null
    readonly target_ref: string
  }>`SELECT source.public_ref AS source_ref, source.name AS source_name,
      target.public_ref AS target_ref
    FROM run_questions AS question
    JOIN sessions AS source
      ON source.session_id = json_extract(question.focus_choice_json, '$.source_session_id')
    JOIN sessions AS target
      ON target.session_id = json_extract(question.focus_choice_json, '$.result_session_id')
    WHERE question.question_id = ${payload.questionId}
      AND question.focus_choice_json IS NOT NULL
      AND json_extract(question.focus_choice_json, '$.decision') = 'open_target'
      AND json_extract(question.focus_choice_json, '$.result_session_id') = ${payload.sessionId}
      AND json_extract(question.focus_choice_json, '$.revision') = ${payload.revision}`
  const owner = rows[0]
  if (owner === undefined)
    return yield* workError("conflict", "The thread no longer lives in this chat")
  const forwarded = yield* sql<{ readonly message_json: string }>`SELECT message_json
    FROM session_messages
    WHERE session_id = ${payload.forwarded.sessionId}
      AND message_id = ${payload.forwarded.messageId}`
  const stored: unknown =
    forwarded[0] === undefined ? undefined : parseJsonText(forwarded[0].message_json)
  const content =
    typeof stored === "object" && stored !== null && "content" in stored
      ? stored.content
      : undefined
  return {
    ...owner,
    source_name: owner.source_name ?? "Source chat",
    images: userContent(content).images
  }
})

export const enqueueRunDelivery = Effect.fn(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly eventId: string
  readonly subject: string
  readonly body: string
  readonly payload: RunDeliveryPayload
  readonly now: string
}) {
  const deliveryId = sha256Hex(options.eventId)
  yield* options.sql`INSERT INTO automation_deliveries (
    delivery_id, task_id, delivered_at, subject, body, payload, status, created_at, destinations
  ) VALUES (${deliveryId}, NULL, NULL, ${options.subject}, ${options.body}, ${JSON.stringify(options.payload)},
    'pending', ${options.now}, '[]') ON CONFLICT(delivery_id) DO NOTHING`.pipe(
    Effect.mapError((cause) => workError("storage", "Could not queue the Run delivery", cause))
  )
  yield* notifyDeliveryAfterCommit(DELIVERY_OUTBOX.workArrivals)
  return deliveryId
})

const WORKER_UPDATE_PREFIX = "Update from the worker:\n"

export const arrivalBody = (
  body: string,
  payload: Pick<RunDeliveryPayload, "kind"> & { readonly progress?: boolean }
): string =>
  payload.kind === RUN_DELIVERY_KIND.result && payload.progress === true
    ? `${WORKER_UPDATE_PREFIX}${body}`
    : body

export const arrivalText = (content: unknown): string =>
  typeof content === "string" ? content : userContent(content).text

export const arrivalIdentitySql = (
  sql: SqlClient.SqlClient,
  sessionId: string,
  content: unknown
): Statement.Statement<Row> =>
  sql`payload IS NOT NULL AND ${turnDeliveryKindSql(sql, sql`payload`)}
    AND json_extract(payload, '$.sessionId') = ${sessionId}
    AND CASE WHEN json_extract(payload, '$.kind') = 'result'
        AND COALESCE(json_extract(payload, '$.progress'), 0) = 1
      THEN ${WORKER_UPDATE_PREFIX} || body
      ELSE body END = ${arrivalText(content)}`
