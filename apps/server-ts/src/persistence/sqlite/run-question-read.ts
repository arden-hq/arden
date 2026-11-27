import type { Statement } from "effect/unstable/sql/Statement"
import type { Row } from "effect/unstable/sql/SqlConnection"
import type {
  Statement as PendingDecisionCardsStatement,
  Statement as QuestionEventsStatement,
  SqlClient
} from "effect/unstable/sql"
import { DateTime, Effect, Option, Schema } from "effect"
import {
  RUN_PAGE,
  RUN_PAGE_NEXT,
  RUN_QUESTION_FILTER,
  RUN_QUESTION_STATE,
  type RunQuestionFilter
} from "@arden-hq/protocol/runs"
import { journalRecordsSql } from "@arden-hq/journal/effect"

import type { WorkStore, WorkStoreError } from "../work/store.js"
import { RunContextSchema } from "../runs/stored-context.js"
import { SESSION_LIFECYCLE_STREAM_ID, type SessionLifecycleEvents } from "../sessions/events.js"
import { causingAutomation, readRunCause } from "./run-cause.js"
import { decodeJson } from "./json.js"
import { decodeOpaque, encodeOpaque } from "../../lib/opaque-ref.js"
import { liftChat } from "./session-rows.js"
import { linkedTask } from "./events.js"
import { ruleSavedInSql } from "./permissions.js"
import { runColumns, type RunColumns, runDestinationSessionId } from "./run-context.js"
import { taskOpenSql } from "./task-status-sql.js"
import { toldKey, UnitOfWork } from "../unit-of-work.js"
import { touch } from "./tells/capture.js"
import {
  type StoredRunQuestion,
  StoredRunQuestionContentSchema,
  StoredRunQuestionSchema
} from "../runs/stored-question.js"
import { workError } from "./work-records.js"

const questionTaskAuthorityPredicate = (
  sql: SqlClient.SqlClient,
  metadata: QuestionEventsStatement.Fragment
) => sql`(
  json_extract(${metadata}, '$.run_context.task.item_id') IS NULL
  OR EXISTS (
    SELECT 1 FROM space_tasks AS question_task
    LEFT JOIN spaces AS question_task_space ON question_task_space.space_id = question_task.space_id
    WHERE question_task.item_id = json_extract(${metadata}, '$.run_context.task.item_id')
      AND question_task.generation = json_extract(${metadata}, '$.run_context.task.generation')
      AND ${taskOpenSql("question_task")}
      AND (question_task.space_id IS NULL OR question_task_space.archived_at IS NULL)
  )
)`

export const runAsksVisiblePredicate = (
  sql: SqlClient.SqlClient,
  run: RunColumns
): QuestionEventsStatement.Statement<Row> =>
  sql`${questionTaskAuthorityPredicate(sql, run.metadata)}
    AND EXISTS (
      SELECT 1 FROM sessions AS question_destination
      LEFT JOIN spaces AS question_destination_space
        ON question_destination_space.space_id = question_destination.space_id
      WHERE question_destination.session_id = ${runDestinationSessionId(sql, run)}
        AND question_destination.archived_at IS NULL
        AND (
          question_destination.space_id IS NULL
          OR question_destination_space.archived_at IS NULL
        )
    )`

export const questionVisiblePredicate = (options: {
  readonly sql: SqlClient.SqlClient
  readonly run: RunColumns
  readonly resolution: QuestionEventsStatement.Fragment
  readonly closedAt: QuestionEventsStatement.Fragment
}): QuestionEventsStatement.Statement<Row> => {
  const { sql, run, resolution, closedAt } = options
  return sql`${resolution} IS NULL AND ${closedAt} IS NULL
    AND ${runAsksVisiblePredicate(sql, run)}`
}

export const appendQuestionChange = Effect.fn(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "appendEventInTransaction">
  readonly questionId: string
}) {
  const rows = yield* options.sql<{
    readonly run_id: string
    readonly session_id: string
    readonly item_id: string | null
  }>`SELECT q.run_id,
    ${runDestinationSessionId(options.sql, runColumns(options.sql, "r"))} AS session_id,
    json_extract(r.metadata_json, '$.run_context.task.item_id') AS item_id
    FROM run_questions AS q JOIN chat_runs AS r ON r.run_id = q.run_id
    WHERE q.question_id = ${options.questionId}`
  const row = rows[0]
  if (!row) return false
  yield* (yield* UnitOfWork).markTold(toldKey.question(options.questionId))
  yield* options.sessionEvents.appendEventInTransaction({
    type: "question_changed",
    question_id: options.questionId,
    run_id: row.run_id,
    session_id: row.session_id,
    task: linkedTask(row.item_id)
  })
  return true
})

export const appendQuestionChanges = Effect.fn("QuestionEvents.appendMany")(function* (options: {
  readonly sql: SqlClient.SqlClient
  readonly sessionEvents: Pick<SessionLifecycleEvents["Service"], "appendEventInTransaction">
  readonly questionIds: ReadonlyArray<string>
}) {
  const questionIds = [...new Set(options.questionIds)].sort()
  yield* Effect.forEach(
    questionIds,
    (questionId) =>
      appendQuestionChange({
        sql: options.sql,
        sessionEvents: options.sessionEvents,
        questionId
      }),
    { discard: true }
  )
})

export const readOpenTaskQuestionIds = Effect.fn("QuestionEvents.readOpenTask")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const rows = yield* sql<{ readonly question_id: string }>`
    SELECT question.question_id
    FROM run_questions AS question
    JOIN chat_runs AS run ON run.run_id = question.run_id
    WHERE ${questionVisiblePredicate({
      sql,
      run: runColumns(sql, "run"),
      resolution: sql`question.resolution`,
      closedAt: sql`question.closed_at`
    })}
      AND json_extract(run.metadata_json, '$.run_context.task.item_id') = ${itemId}
    ORDER BY question.question_id`
  return rows.map((row) => row.question_id)
})

const asking = (sql: SqlClient.SqlClient) => sql`JOIN chat_runs AS card_run
  ON card_run.run_id = source.run_id AND ${runAsksVisiblePredicate(sql, runColumns(sql, "card_run"))}`

const destination = (sql: SqlClient.SqlClient) =>
  sql`COALESCE(${runDestinationSessionId(sql, runColumns(sql, "card_run"))}, source.session_id)
    AS destination_session_id,
    COALESCE(json_extract(card_run.metadata_json, '$.run_context.belongs_to'),
      json_extract(card_run.metadata_json, '$.run_context.origin')) AS work_json`

export const pendingDecisionCards = (
  sql: SqlClient.SqlClient,
  session: PendingDecisionCardsStatement.Fragment = sql`1 = 1`
): PendingDecisionCardsStatement.Statement<Row> => sql`
  SELECT source.run_id, source.session_id, source.tool_call_id, source.tool_name,
         source.action, source.scope, source.preview, source.diff, source.requested_at,
         source.kind, source.payload_json, source.expires_at, source.result_feedback,
         source.resolution_json, source.status, source.resolved_at,
         CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END AS source,
         ${destination(sql)}
  FROM pending_approvals AS source ${asking(sql)}
  WHERE source.status = 'pending' AND ${session}
`

export const decisionRoutesSql = (
  sql: SqlClient.SqlClient
): PendingDecisionCardsStatement.Statement<Row> => sql`
  SELECT visibility.viewer_session_id, visibility.source_session_id, visibility.source_kind,
    visibility.run_id, visibility.tool_call_id, visibility.route_basis AS basis
  FROM pending_decision_visibility AS visibility
  UNION ALL
  SELECT card.destination_session_id, card.session_id, card.source, card.run_id,
    card.tool_call_id, 'destination_v1'
  FROM (${pendingDecisionCards(sql)}) AS card
  WHERE NOT EXISTS (SELECT 1 FROM pending_decision_visibility AS seen
    WHERE seen.source_kind = card.source AND seen.run_id = card.run_id
      AND seen.tool_call_id = card.tool_call_id
      AND seen.viewer_session_id = card.destination_session_id)
`

export const visiblePendingDecisionCards = (
  sql: SqlClient.SqlClient,
  viewerSessionId: string
): PendingDecisionCardsStatement.Statement<Row> => sql`
  SELECT card.* FROM (${pendingDecisionCards(sql)}) AS card
  WHERE EXISTS (SELECT 1 FROM (${decisionRoutesSql(sql)}) AS route
    WHERE route.viewer_session_id = ${viewerSessionId} AND route.source_kind = card.source
      AND route.run_id = card.run_id AND route.tool_call_id = card.tool_call_id)
`

export interface QuestionRow {
  readonly question_id: string
  readonly run_id: string
  readonly turn_id: string
  readonly session_id: string
  readonly content: string
  readonly context: string
  readonly resolution: string | null
  readonly continuation: string | null
  readonly focus_choice: string | null
  readonly permission_offer: string | null
  readonly continuity_revision: number | null
  readonly destination_session_id: string
  readonly created_at: string
  readonly status: string
  readonly timer: string | null
  readonly contract_proposal: string | null
  readonly source_title: string | null
}
const CursorSchema = Schema.Struct({ at: Schema.String, id: Schema.String })

export interface RunQuestionReader {
  readonly get: (id: string) => Effect.Effect<StoredRunQuestion, WorkStoreError>
  readonly questions: WorkStore["Service"]["questions"]
  readonly select: Statement<Row>
  readonly openSelect: Statement<Row>
  readonly decode: (row: QuestionRow) => Effect.Effect<StoredRunQuestion, WorkStoreError>
}

export const makeRunQuestionReader = (sql: SqlClient.SqlClient): RunQuestionReader => {
  const decode = Effect.fn(
    function* (row: QuestionRow) {
      const context = yield* decodeJson(RunContextSchema, row.context)
      const content = yield* decodeJson(StoredRunQuestionContentSchema, row.content)
      const resolution =
        row.resolution === null ? null : yield* decodeJson(Schema.Json, row.resolution)
      const continuation =
        row.continuation === null ? null : yield* decodeJson(Schema.Json, row.continuation)
      const focusChoice =
        row.focus_choice === null ? null : yield* decodeJson(Schema.Json, row.focus_choice)
      const {
        permission_offer: offer,
        timer: encodedTimer,
        contract_proposal: encodedProposal,
        source_title: sourceTitle,
        ...fields
      } = row
      const timer = encodedTimer === null ? undefined : yield* decodeJson(Schema.Json, encodedTimer)
      const contractProposal =
        encodedProposal === null ? undefined : yield* decodeJson(Schema.Json, encodedProposal)
      const permissionOffer = offer === null ? null : yield* decodeJson(Schema.Json, offer)
      return yield* Schema.decodeUnknownEffect(StoredRunQuestionSchema)({
        ...fields,
        permission_offer: permissionOffer,
        context,
        content,
        resolution,
        continuation,
        focus_choice: focusChoice,
        ...(timer === undefined ? {} : { timer }),
        ...(contractProposal === undefined ? {} : { contract_proposal: contractProposal }),
        ...(sourceTitle === null ? {} : { source_title: sourceTitle })
      })
    },
    Effect.mapError((cause) => workError("storage", "Stored Run question is corrupt", cause))
  )

  const destinationSessionId = runDestinationSessionId(sql, runColumns(sql, "r"))
  const select = sql`SELECT q.question_id, q.run_id, json_extract(r.metadata_json, '$.turn_id') AS turn_id, r.session_id, q.content, q.resolution, q.created_at,
    json_extract(r.metadata_json, '$.run_context') AS context,
    CASE WHEN q.focus_choice_json IS NULL THEN NULL ELSE json_object(
      'space_id', json_extract(q.focus_choice_json, '$.space_id'),
      'revision', json_extract(q.focus_choice_json, '$.revision'),
      'status', json_extract(q.focus_choice_json, '$.status')
    ) END AS focus_choice,
    CASE WHEN q.permission_offer_json IS NULL THEN NULL
      ELSE json_object('tool_name', json_extract(q.permission_offer_json, '$.tool_name'), 'saved_in', json((
        SELECT ${ruleSavedInSql(sql, { kind: sql`rule.list_kind`, spaceId: sql`rule.space_id` })}
        FROM permission_rules AS rule
        WHERE rule.source_question_id = q.question_id LIMIT 1))) END AS permission_offer,
    CASE WHEN timer.question_id IS NULL THEN NULL ELSE json_object(
      'expires_at', timer.expires_at, 'seconds', timer.seconds,
      'fallback_choice_id', timer.fallback_choice_id, 'status', timer.status
    ) END AS timer,
    CASE WHEN proposal.question_id IS NULL THEN NULL ELSE json_object(
      'item_id', proposal.item_id,
      'task', COALESCE(proposal_task.text, ''),
      'change', CASE
        WHEN json_extract(proposal.change_json, '$.kind') = 'retire' THEN 'remove'
        WHEN json_extract(proposal.change_json, '$.replaces') IS NOT NULL THEN 'replace'
        ELSE 'add' END,
      'line', COALESCE(CASE WHEN json_extract(proposal.change_json, '$.kind') = 'retire'
        THEN (SELECT retired.text FROM task_contract_lines AS retired
          WHERE retired.line_id = json_extract(proposal.change_json, '$.line_id'))
        ELSE json_extract(proposal.change_json, '$.line.text') END, '')
    ) END AS contract_proposal,
    COALESCE(${destinationSessionId}, r.session_id) AS destination_session_id,
    -- The chat that asked, by name: a run copy has none, so its parent's.
    COALESCE(NULLIF(trim(asking.name), ''), NULLIF(trim(asking_parent.name), '')) AS source_title,
    CASE WHEN json_extract(question_change.data_json, '$.session_id') IS ${destinationSessionId}
      THEN question_change.sequence ELSE NULL END AS continuity_revision,
    CASE
      WHEN delivery.status = 'pending' THEN json_object('kind', 'queued')
      -- Delivered into the asking run itself: the answer steered that run. Its
      -- receipt says whether the run has read it yet.
      WHEN delivery.status = 'delivered' AND substr(json_extract(delivery.destinations, '$[0]'), 6) = q.run_id
        AND answer_receipt.status = 'queued'
        THEN json_object('kind', 'steering', 'run_id', q.run_id)
      WHEN delivery.status = 'delivered' AND substr(json_extract(delivery.destinations, '$[0]'), 6) = q.run_id
        THEN json_object('kind', 'steered', 'run_id', q.run_id, 'at', COALESCE(answer_receipt.updated_at, delivery.delivered_at))
      WHEN delivery.status = 'delivered' THEN json_object('kind', 'started', 'run_id', substr(json_extract(delivery.destinations, '$[0]'), 6), 'at', delivery.delivered_at)
      WHEN delivery.status = 'discarded' AND json_extract(delivery.payload, '$.withdrawal.reason') IS NOT NULL
        THEN json_object('kind', 'withdrawn', 'reason', json_extract(delivery.payload, '$.withdrawal.reason'), 'at', json_extract(delivery.payload, '$.withdrawal.at'))
      ELSE NULL END AS continuation,
    CASE WHEN q.resolution IS NOT NULL THEN 'resolved'
      WHEN q.closed_at IS NOT NULL THEN 'closed'
      WHEN json_extract(r.metadata_json, '$.run_context.task.item_id') IS NOT NULL
        AND task.generation IS NOT json_extract(r.metadata_json, '$.run_context.task.generation') THEN 'closed'
      WHEN task.status = 'deferred' THEN 'suspended'
      WHEN NOT (${questionVisiblePredicate({
        sql,
        run: runColumns(sql, "r"),
        resolution: sql`q.resolution`,
        closedAt: sql`q.closed_at`
      })}) THEN 'closed'
      ELSE 'open' END AS status
    FROM run_questions AS q JOIN chat_runs AS r ON r.run_id = q.run_id
    -- The unary + on q.question_id here and below drops its TEXT affinity, so the
    -- comparison matches the expression index and each question is one lookup.
    LEFT JOIN automation_deliveries AS delivery ON json_extract(delivery.payload, '$.questionId') = +q.question_id
      AND json_extract(delivery.payload, '$.kind') = 'answer'
    LEFT JOIN chat_idempotency_keys AS answer_receipt
      ON answer_receipt.session_id = json_extract(delivery.payload, '$.sessionId')
      AND answer_receipt.client_id = delivery.message_id
    LEFT JOIN sessions AS asking ON asking.session_id = COALESCE(
      json_extract(r.metadata_json, '$.run_context.origin.session_id'), r.session_id)
    LEFT JOIN sessions AS asking_parent ON asking_parent.session_id = asking.parent_session_id
    LEFT JOIN run_question_timers AS timer ON timer.question_id = q.question_id
    LEFT JOIN task_contract_proposals AS proposal ON proposal.question_id = q.question_id
    LEFT JOIN space_tasks AS proposal_task ON proposal_task.item_id = proposal.item_id
    -- Each question's latest change: one lookup in idx_journal_question_latest.
    LEFT JOIN ${journalRecordsSql(sql)} AS question_change
      ON question_change.stream_id = ${SESSION_LIFECYCLE_STREAM_ID}
      AND question_change.sequence = (
        SELECT MAX(record.sequence) FROM ${journalRecordsSql(sql)} AS record
        WHERE record.stream_id = ${SESSION_LIFECYCLE_STREAM_ID} AND record.event_type = 'question_changed'
          AND json_extract(record.data_json, '$.question_id') = +q.question_id)
    LEFT JOIN space_tasks AS task ON task.item_id = json_extract(r.metadata_json, '$.run_context.task.item_id')
    LEFT JOIN spaces AS space ON space.space_id = task.space_id`
  const openSelect = sql`${select} WHERE q.resolution IS NULL AND q.closed_at IS NULL`

  const get = Effect.fn(function* (id: string) {
    const rows = yield* sql<QuestionRow>`${select} WHERE q.question_id = ${id}`.pipe(
      Effect.mapError((cause) => workError("storage", "Could not read Run question", cause))
    )
    if (!rows[0]) return yield* workError("not_found", "Question not found")
    return yield* decode(rows[0])
  })

  const questionFilterClauses = (filter: RunQuestionFilter) => {
    switch (filter.kind) {
      case RUN_QUESTION_FILTER.all:
        return []
      case RUN_QUESTION_FILTER.session:
        return [
          sql`(session_id = ${filter.session_id}
      OR json_extract(context, '$.origin.session_id') = ${filter.session_id}
      OR EXISTS (SELECT 1 FROM chat_runs AS destined_run
        WHERE destined_run.run_id = question_scope.run_id
          AND ${runDestinationSessionId(sql, runColumns(sql, "destined_run"))} = ${filter.session_id})
      OR EXISTS (SELECT 1 FROM space_tasks AS asking_task
        WHERE asking_task.item_id = json_extract(question_scope.context, '$.task.item_id')
          AND asking_task.home_session_id = ${filter.session_id}))`
        ]
      case RUN_QUESTION_FILTER.space:
        return [
          sql`EXISTS (
      SELECT 1 FROM chat_runs AS owner_run
      JOIN sessions AS owner_session
        ON owner_session.session_id = ${runDestinationSessionId(sql, runColumns(sql, "owner_run"))}
      JOIN spaces AS owner_space ON owner_space.space_id = owner_session.space_id
      WHERE owner_run.run_id = question_scope.run_id
        AND owner_session.space_id = ${filter.space_id}
        AND owner_session.archived_at IS NULL
        AND owner_space.archived_at IS NULL
    )`
        ]
      case RUN_QUESTION_FILTER.task:
        return [sql`json_extract(context, '$.task.item_id') = ${filter.item_id}`]
    }
  }

  const questions: WorkStore["Service"]["questions"] = Effect.fn(function* (request) {
    const decodedCursor =
      request.page.kind === RUN_PAGE.first
        ? undefined
        : decodeOpaque(CursorSchema, request.page.cursor)
    if (decodedCursor !== undefined && Option.isNone(decodedCursor)) {
      return yield* workError("invalid", "Invalid question cursor")
    }
    const cursor = decodedCursor?.value
    const clauses = [sql`1 = 1`, ...questionFilterClauses(request.filter)]
    if (request.state !== RUN_QUESTION_STATE.all) clauses.push(sql`status = 'open'`)
    if (cursor)
      clauses.push(
        sql`(created_at < ${cursor.at} OR (created_at = ${cursor.at} AND question_id < ${cursor.id}))`
      )
    const rows =
      yield* sql<QuestionRow>`SELECT * FROM (${request.state === RUN_QUESTION_STATE.all ? select : openSelect}) AS question_scope WHERE ${sql.and(clauses)} ORDER BY created_at DESC, question_id DESC LIMIT 101`.pipe(
        Effect.mapError((cause) => workError("storage", "Could not list Run questions", cause))
      )
    const visible = rows.slice(0, 100)
    const last = visible.at(-1)
    return {
      questions: yield* Effect.forEach(visible, decode),
      next:
        rows.length > 100 && last
          ? {
              kind: RUN_PAGE_NEXT.more,
              cursor: encodeOpaque({ at: last.created_at, id: last.question_id })
            }
          : { kind: RUN_PAGE_NEXT.end }
    }
  })
  return { get, questions, select, openSelect, decode }
}

type AskChange =
  | {
      readonly kind: "approval_opened"
      readonly runId: string
      readonly sessionId: string
      readonly toolCallId: string
      readonly toolName: string
    }
  | { readonly kind: "question_changed"; readonly questionId: string }

export const journalAskChange = Effect.fn("AskChanges.journal")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: Pick<
    SessionLifecycleEvents["Service"],
    "appendEventInTransaction" | "appendInTransaction"
  >,
  change: AskChange
) {
  switch (change.kind) {
    case "approval_opened": {
      yield* markAskDestination(sql, sessionEvents, change.runId)
      const cause = yield* readRunCause(sql, change.runId)
      yield* sessionEvents.appendEventInTransaction({
        type: "approval_waiting",
        run_id: change.runId,
        session_id: change.sessionId,
        tool_call_id: change.toolCallId,
        tool_name: change.toolName,
        ...cause
      })
      return true
    }
    case "question_changed": {
      const open = yield* sql<{ readonly run_id: string }>`SELECT run_id FROM run_questions
        WHERE question_id = ${change.questionId} AND resolution IS NULL AND closed_at IS NULL`
      if (open[0] !== undefined) yield* markAskDestination(sql, sessionEvents, open[0].run_id)
      return yield* appendQuestionChange({ sql, sessionEvents, questionId: change.questionId })
    }
  }
})

const refreshAskDestination = Effect.fn("AskChanges.refreshDestination")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: Pick<SessionLifecycleEvents["Service"], "appendInTransaction">,
  runId: string
) {
  const rows = yield* sql<{ readonly session_id: string }>`SELECT destination.session_id
    FROM chat_runs AS run
    JOIN sessions AS destination ON destination.session_id = ${runDestinationSessionId(sql, runColumns(sql, "run"))}
    WHERE run.run_id = ${runId} AND destination.session_id <> run.session_id
      AND destination.session_type IN ('chat', 'channel')`
  if (rows[0] !== undefined)
    yield* sessionEvents.appendInTransaction("session_activity", rows[0].session_id)
})

const markAskDestination = Effect.fn("AskChanges.markDestination")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: Pick<
    SessionLifecycleEvents["Service"],
    "appendEventInTransaction" | "appendInTransaction"
  >,
  runId: string
) {
  const at = DateTime.formatIso(yield* DateTime.now)
  const rows = yield* sql<{ readonly session_id: string }>`SELECT destination.session_id
    FROM chat_runs AS run
    JOIN sessions AS destination ON destination.session_id = ${runDestinationSessionId(sql, runColumns(sql, "run"))}
    WHERE run.run_id = ${runId} AND destination.session_id <> run.session_id
      AND destination.session_type IN ('chat', 'channel')`
  const destination = rows[0]
  if (destination !== undefined)
    yield* liftChat(sql, sessionEvents, { sessionId: destination.session_id, at })
})

export const announceRunAskChange = Effect.fn("AskChanges.announceRunAsk")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"],
  runId: string
) {
  yield* refreshAskDestination(sql, sessionEvents, runId)
  const owners = yield* sql<{ readonly task_id: string | null }>`
    SELECT ${causingAutomation(sql, "run")} AS task_id
    FROM chat_runs AS run WHERE run.run_id = ${runId}`
  for (const owner of owners)
    if (owner.task_id !== null) yield* touch(sql, "automation", owner.task_id)
})
