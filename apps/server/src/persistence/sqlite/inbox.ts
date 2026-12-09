import type { Statement } from "effect/unstable/sql/Statement"
import { APPROVAL_TEXT, type RunApproval, type RunApprovalText } from "@arden-hq/protocol/runs"
import { DateTime, Effect, Schema } from "effect"
import {
  INBOX_ITEM_LIMIT,
  INBOX_SCOPE,
  INBOX_SPACE,
  type InboxSpace,
  type InboxTaskReason
} from "@arden-hq/protocol/inbox"
import { SPACE_TASK_WAITING_ON } from "@arden-hq/protocol/spaces/work"
import { SqlClient } from "effect/unstable/sql"
import { quoted } from "@arden-hq/std/count"

import type { PersistenceDeps } from "./deps.js"
import { MAX_SCRIPT_RESULT_ATTEMPTS } from "../scripts/results.js"
import { NOTICE_NAMESPACE } from "./settings-document.js"
import {
  automationFailureEntries,
  collapseWhitespace,
  failureCause,
  type FailureRow,
  later,
  type PauseRow,
  type SpacePauseRow,
  timeValue,
  unread
} from "./inbox-failures.js"
import { countsAsRun } from "./automation-rows.js"
import { type ApprovalRow, decodeRunApproval, failureNeedsOwner } from "./run-authority.js"
import {
  makeRunQuestionReader,
  pendingDecisionCards,
  type QuestionRow
} from "./run-question-read.js"
import { outcomeSql } from "./automation-run-outcome.js"
import { OPEN_CARD_PARKED } from "./task-next-move.js"
import { taskHasHold } from "./work-records.js"
import { taskOpenSql } from "./task-status-sql.js"
import {
  type InboxApprovalEntry,
  type InboxBlockedTaskEntry,
  type InboxDismissScope,
  type InboxEntry,
  type InboxEntryGroup,
  type InboxFailureEntry,
  type InboxIncidentEntry,
  type InboxPlanLimitEntry,
  type InboxQuestionEntry,
  type InboxReadScope,
  InboxStore,
  InboxStoreError,
  type OpenAsks
} from "../inbox/store.js"

interface TaskRow {
  readonly item_id: string
  readonly space_id: string | null
  readonly stable_key: string
  readonly seq: number | null
  readonly text: string
  readonly waiting_on: string
  readonly updated_at: string
  readonly block_reason: string | null
}

interface CommentRow {
  readonly item_id: string
  readonly body: string
  readonly created_at: string
}

interface SpaceRow {
  readonly space_id: string
  readonly name: string
}

interface AbandonedDeliveryRow {
  readonly workflow_ref: string
  readonly attempt: number
  readonly origin_run_id: string
  readonly space_id: string | null
  readonly chat_name: string | null
  readonly last_error: string | null
  readonly settled_at: string
}

interface IncidentRow {
  readonly incident_id: string
  readonly delivery_id: string
  readonly code: "delivery.unroutable"
  readonly summary: string
  readonly source_run_id: string
  readonly created_at: string
}

interface MarkRow {
  readonly item_key: string
  readonly read_at: string
}

interface DismissRow {
  readonly item_key: string
  readonly dismissed_at: string
}

interface Snapshot {
  readonly questions: OpenAsks["questions"]
  readonly now: string
  readonly spaces: ReadonlyArray<SpaceRow>
  readonly tasks: ReadonlyArray<TaskRow>
  readonly comments: ReadonlyArray<CommentRow>
  readonly approvals: ReadonlyArray<RunApproval>
  readonly failures: ReadonlyArray<FailureRow>
  readonly pauses: ReadonlyArray<PauseRow>
  readonly spacePauses: ReadonlyArray<SpacePauseRow>
  readonly abandonedDeliveries: ReadonlyArray<AbandonedDeliveryRow>
  readonly incidents: ReadonlyArray<IncidentRow>
  readonly marks: ReadonlyArray<MarkRow>
  readonly dismissals: ReadonlyArray<DismissRow>
  readonly planLimitNotice: string | undefined
}

type StoreOperation = "view" | "mark_read" | "dismiss"
type OpenAsksOperation = StoreOperation | "open_asks"

const FAILURE_WINDOW_DAYS = 7
const AUTOMATION_FAILED_PREFIX = "automation-failed:"

const storeError = (
  operation: OpenAsksOperation,
  reason: "invalid" | "not_found" | "storage",
  message: string,
  cause?: unknown
): InboxStoreError =>
  new InboxStoreError({ operation, reason, message, ...(cause === undefined ? {} : { cause }) })

const preserveInbox = (operation: OpenAsksOperation, message: string) => (cause: unknown) =>
  cause instanceof InboxStoreError ? cause : storeError(operation, "storage", message, cause)

const group = (
  key: string,
  title: string,
  items: ReadonlyArray<InboxEntry>,
  place:
    | { readonly kind: "space"; readonly space: InboxSpace }
    | { readonly kind: Exclude<InboxEntryGroup["kind"], "space"> }
): InboxEntryGroup => ({
  ...place,
  key,
  title,
  count: items.filter((i) => i.counted).length,
  items
})

const byRecency = <T extends { readonly at: string; readonly key: string }>(
  items: ReadonlyArray<T>
): Array<T> =>
  [...items].sort((left, right) => {
    const diff = timeValue(right.at) - timeValue(left.at)
    return diff === 0 || Number.isNaN(diff) ? right.key.localeCompare(left.key) : diff
  })

const newestFirst = <T>(
  items: ReadonlyArray<T>,
  at: (item: T) => string,
  key: (item: T) => string
): Array<T> =>
  byRecency(items.map((item) => ({ item, at: at(item), key: key(item) }))).map((x) => x.item)

const approvalKey = (approval: RunApproval): string =>
  `approval:${approval.run_id}:${approval.tool_call_id}`

const capGroups = (groups: ReadonlyArray<InboxEntryGroup>) => {
  const result: Array<InboxEntryGroup> = []
  let remaining = INBOX_ITEM_LIMIT
  for (const current of groups) {
    if (remaining <= 0) break
    const items = current.items.slice(0, remaining)
    remaining -= items.length
    result.push({ ...current, items, count: items.filter((item) => item.counted).length })
  }
  return result
}

const noticeFields = {
  usedPercent: Schema.Number,
  windowSeconds: Schema.Number,
  resetsAt: Schema.String,
  since: Schema.String
} as const

const PlanLimitNoticeSchema = Schema.Union([
  Schema.Struct({ ...noticeFields, level: Schema.Literal("used_up"), limitPercent: Schema.Null }),
  Schema.Struct({
    ...noticeFields,
    level: Schema.Literals(["background", "arden"]),
    limitPercent: Schema.Number
  })
])

const planLimitEntries = Effect.fn("SqliteInbox.planLimitEntries")(function* (
  operation: StoreOperation,
  stored: string | undefined,
  marks: ReadonlyMap<string, string>
) {
  if (stored === undefined) return [] as ReadonlyArray<InboxPlanLimitEntry>
  const notice = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PlanLimitNoticeSchema))(
    stored
  ).pipe(
    Effect.mapError((cause) =>
      storeError(operation, "storage", "Stored plan limit notice is corrupt", cause)
    )
  )
  const key = `plan_limit:${notice.level}:${notice.resetsAt}`
  return [
    {
      source: "plan_limit",
      key,
      groupKey: "limits",
      at: notice.since,
      counted: true,
      unread: unread(notice.since, marks.get(key)),
      readAt: marks.get(key),
      reached:
        notice.limitPercent === null
          ? { level: notice.level }
          : { level: notice.level, limit_percent: notice.limitPercent },
      usedPercent: notice.usedPercent,
      windowSeconds: notice.windowSeconds,
      resetsAt: notice.resetsAt
    } satisfies InboxPlanLimitEntry
  ]
})

export const failureRows = (
  sql: SqlClient.SqlClient,
  cutoff: string
): Statement<FailureRow> => sql<FailureRow>`
  WITH stuck AS (
    SELECT item_id FROM space_tasks AS stuck
    WHERE ${taskOpenSql("stuck")} AND stuck.owner = 'worker' AND stuck.next_attempt_at IS NULL
  ),
  stuck_chat AS (
    SELECT chat.run_id FROM stuck
    CROSS JOIN chat_runs AS chat
      ON json_extract(chat.metadata_json, '$.run_context.task.item_id') = +stuck.item_id
  ),
  failed_attempt AS (
    SELECT id FROM automation_runs
    WHERE status = 'failed' AND julianday(started_at) >= julianday(${cutoff})
    UNION SELECT id FROM automation_runs
    WHERE status = 'failed' AND julianday(started_at) IS NULL
    UNION SELECT attempt.id FROM stuck
    CROSS JOIN automation_runs AS attempt ON attempt.item_id = stuck.item_id
    WHERE +attempt.status = 'failed'
    UNION SELECT attempt.id FROM stuck_chat
    CROSS JOIN automation_runs AS attempt ON attempt.chat_run_id = stuck_chat.run_id
    WHERE attempt.status = 'failed'
  ),
  failed_ending AS (
    SELECT attempt.chat_run_id AS run_id FROM failed_attempt
    CROSS JOIN automation_runs AS attempt ON attempt.id = failed_attempt.id
    WHERE attempt.chat_run_id IS NOT NULL
    UNION SELECT run_id FROM run_endings
    WHERE status = 'failed' AND decided = 1 AND julianday(occurred_at) >= julianday(${cutoff})
    UNION SELECT run_id FROM run_endings
    WHERE status = 'failed' AND decided = 1 AND julianday(occurred_at) IS NULL
    UNION SELECT run_id FROM stuck_chat
  ),
  candidate AS (
    SELECT 1 AS source, COALESCE(attempt.id, 0) AS id, attempt.task_id AS task_id, ending.run_id AS chat_run_id,
      COALESCE(attempt.started_at, ending.occurred_at) AS started_at,
      CASE WHEN attempt.id IS NULL THEN ending.text ELSE attempt.error END AS error,
      chat.error_code AS error_code,
      COALESCE(scheduled.owner_space_id, json_extract(attempt.origin, '$.space_id'),
        (SELECT space_id FROM space_tasks WHERE item_id = COALESCE(attempt.item_id,
          json_extract(chat.metadata_json, '$.run_context.task.item_id'))),
        session.space_id) AS space_id,
      COALESCE(attempt.item_id,
        json_extract(chat.metadata_json, '$.run_context.task.item_id')) AS item_id,
      chat.status AS chat_status
    FROM failed_ending
    CROSS JOIN run_endings AS ending ON ending.run_id = failed_ending.run_id
    JOIN chat_runs AS chat ON chat.run_id = ending.run_id
    JOIN sessions AS session ON session.session_id = chat.session_id
    LEFT JOIN automation_runs AS attempt ON attempt.chat_run_id = ending.run_id
    LEFT JOIN scheduled_tasks AS scheduled ON scheduled.task_id = attempt.task_id
    WHERE ${failureNeedsOwner(sql)}
      AND (attempt.id IS NULL
        OR (attempt.status = 'failed' AND ${outcomeSql(sql, sql`attempt`)} = 'failed'))
    UNION ALL
    SELECT 2, attempt.id, attempt.task_id, NULL, attempt.started_at, attempt.error, NULL,
      COALESCE(scheduled.owner_space_id, json_extract(attempt.origin, '$.space_id')),
      attempt.item_id, NULL
    FROM failed_attempt
    CROSS JOIN automation_runs AS attempt ON attempt.id = failed_attempt.id
    JOIN entity_events AS event ON event.key = ${AUTOMATION_FAILED_PREFIX} || attempt.id
    LEFT JOIN scheduled_tasks AS scheduled ON scheduled.task_id = attempt.task_id
    WHERE event.entity = 'automation' AND event.event = 'failed'
      AND attempt.status = 'failed' AND ${outcomeSql(sql, sql`attempt`)} = 'failed'
    UNION ALL
    SELECT 3, attempt.id, attempt.task_id, attempt.chat_run_id, attempt.started_at, attempt.error,
      (SELECT error_code FROM chat_runs WHERE run_id = attempt.chat_run_id),
      COALESCE((SELECT owner_space_id FROM scheduled_tasks WHERE task_id = attempt.task_id),
        json_extract(attempt.origin, '$.space_id'),
        (SELECT space_id FROM space_tasks WHERE item_id = attempt.item_id)),
      attempt.item_id,
      (SELECT status FROM chat_runs WHERE run_id = attempt.chat_run_id)
    FROM failed_attempt
    CROSS JOIN automation_runs AS attempt ON attempt.id = failed_attempt.id
    WHERE attempt.status = 'failed' AND ${outcomeSql(sql, sql`attempt`)} = 'failed'
      AND NOT EXISTS (SELECT 1 FROM run_endings
        WHERE run_id = attempt.chat_run_id AND decided = 1 AND status = 'failed')
      AND NOT EXISTS (SELECT 1 FROM entity_events
        WHERE key = ${AUTOMATION_FAILED_PREFIX} || attempt.id)
  )
  SELECT id, task_id, chat_run_id, started_at, error, error_code, space_id
  FROM candidate
  WHERE COALESCE(candidate.chat_status, '') <> 'cancelled'
    AND NOT EXISTS (
      SELECT 1 FROM automation_runs AS completed
      WHERE completed.task_id = candidate.task_id AND completed.status = 'completed'
        AND ${countsAsRun(sql, sql`completed`)}
        AND julianday(completed.started_at) > julianday(candidate.started_at)
    )
    AND (
      julianday(candidate.started_at) IS NULL OR
      julianday(candidate.started_at) >= julianday(${cutoff}) OR
      EXISTS (
        SELECT 1 FROM space_tasks AS stuck
        WHERE stuck.item_id = candidate.item_id
          AND ${taskOpenSql("stuck")} AND stuck.owner = 'worker' AND stuck.next_attempt_at IS NULL
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM space_tasks AS task
      WHERE task.item_id = candidate.item_id AND ${taskOpenSql("task")}
        AND task.next_attempt_at IS NOT NULL
    )
  ORDER BY id, source, chat_run_id`

const spokenDescription = (value: RunApprovalText): RunApprovalText => {
  if (value.kind === APPROVAL_TEXT.none) return value
  let text = value.text
  let searchFrom = 0
  while (searchFrom < text.length) {
    const open = text.indexOf("(", searchFrom)
    if (open < 0) break
    const close = text.indexOf(")", open + 1)
    if (close < 0) break
    const inner = text.slice(open + 1, close)
    const tilde = inner.indexOf("~")
    const suffix = tilde < 0 ? "" : inner.slice(tilde + 1)
    if (suffix.length >= 4 && /^[a-z0-9]+$/.test(suffix)) {
      text = `${text.slice(0, open).trimEnd()}${text.slice(close + 1)}`
      searchFrom = open
    } else {
      searchFrom = close + 1
    }
  }
  const result = collapseWhitespace(text)
  return result.length === 0
    ? { kind: APPROVAL_TEXT.none }
    : { kind: APPROVAL_TEXT.text, text: result }
}

const makeOpenAsksLoader = (sql: SqlClient.SqlClient) => {
  const questionReader = makeRunQuestionReader(sql)
  return (operation: OpenAsksOperation): Effect.Effect<OpenAsks, InboxStoreError> =>
    Effect.gen(function* () {
      const questionRows =
        yield* sql<QuestionRow>`SELECT * FROM (${questionReader.openSelect}) WHERE status = 'open'`
      const questions = yield* Effect.forEach(questionRows, questionReader.decode)
      const approvalRows = yield* sql<ApprovalRow>`
        SELECT run_id, session_id, destination_session_id, work_json, tool_call_id, tool_name, action,
               scope, preview, diff, requested_at, kind, payload_json, source
        FROM (${pendingDecisionCards(sql)})`
      const approvals = yield* Effect.forEach(approvalRows, (row) =>
        decodeRunApproval(row).pipe(
          Effect.map((approval): RunApproval => ({
            ...approval,
            description: spokenDescription(approval.description)
          }))
        )
      )
      return {
        questions: newestFirst(
          questions,
          (q) => q.created_at,
          (q) => q.question_id
        ),
        approvals: newestFirst(approvals, (a) => a.at, approvalKey)
      }
    }).pipe(Effect.mapError(preserveInbox(operation, "Could not read Inbox open asks")))
}

const makeSnapshotLoader = (sql: SqlClient.SqlClient) => {
  const loadOpenAsks = makeOpenAsksLoader(sql)
  return (
    operation: StoreOperation,
    now: string,
    cutoff: string
  ): Effect.Effect<Snapshot, InboxStoreError> =>
    Effect.gen(function* () {
      const { questions, approvals } = yield* loadOpenAsks(operation)
      const spaces =
        yield* sql<SpaceRow>`SELECT space_id, name FROM spaces WHERE archived_at IS NULL`
      const tasks = yield* sql<TaskRow>`
        SELECT item.item_id, item.space_id, item.stable_key, item.seq,
               item.text, item.waiting_on, item.updated_at,
               (SELECT event.summary FROM space_task_events AS event
                WHERE event.item_id = item.item_id AND event.event_type = 'blocked'
                ORDER BY event.event_id DESC LIMIT 1) AS block_reason
        FROM space_tasks AS item
        LEFT JOIN spaces AS space ON space.space_id = item.space_id
        WHERE (item.space_id IS NULL OR space.archived_at IS NULL)
          AND item.blocked = 1 AND NOT ${taskHasHold(sql, sql`item`)} AND ${taskOpenSql("item")}`
      const comments =
        tasks.length === 0
          ? []
          : yield* sql<CommentRow>`
              SELECT item_id, body, created_at FROM (
                SELECT comment.item_id, comment.body, comment.created_at,
                       ROW_NUMBER() OVER (
                         PARTITION BY comment.item_id
                         ORDER BY julianday(comment.created_at) DESC, comment.comment_id DESC
                       ) AS recency
                FROM space_task_comments AS comment
                JOIN space_tasks AS item
                  ON item.item_id = comment.item_id AND item.blocked = 1 AND ${taskOpenSql("item")}
                LEFT JOIN spaces AS space ON space.space_id = item.space_id
                WHERE comment.kind = 'ask' AND comment.author != 'user'
                  AND (item.space_id IS NULL OR space.archived_at IS NULL)
              ) WHERE recency = 1`
      const failures = yield* failureRows(sql, cutoff)
      const pauses = yield* sql<PauseRow>`
        SELECT task_id, json_extract(payload, '$.attemptId') AS attempt_id,
          json_extract(payload, '$.resumedAt') IS NOT NULL AS resumed
        FROM automation_deliveries
        WHERE task_id IS NOT NULL AND json_extract(payload, '$.kind') = 'automation_paused'`
      const spacePauses = yield* sql<SpacePauseRow>`
        SELECT delivery_id, task_id, created_at FROM automation_deliveries
        WHERE task_id IS NOT NULL AND json_extract(payload, '$.kind') = 'automation_space_paused'
          AND json_extract(payload, '$.resumedAt') IS NULL`
      const abandonedDeliveries = yield* sql<AbandonedDeliveryRow>`
        SELECT json_extract(delivery.payload, '$.workflowRef') AS workflow_ref,
               json_extract(delivery.payload, '$.attempt') AS attempt,
               json_extract(delivery.payload, '$.originRunId') AS origin_run_id,
               session.space_id, session.name AS chat_name,
               delivery.last_error, delivery.created_at AS settled_at
        FROM automation_deliveries AS delivery
        JOIN sessions AS session ON session.session_id = json_extract(delivery.payload, '$.sessionId')
        WHERE delivery.status = 'pending'
          AND json_extract(delivery.payload, '$.kind') = 'script_result'
          AND delivery.attempt_count >= ${MAX_SCRIPT_RESULT_ATTEMPTS}`
      const incidents = yield* sql<IncidentRow>`
        SELECT incident_id, delivery_id, code, summary, source_run_id, created_at FROM delivery_incidents`
      const marks = yield* sql<MarkRow>`SELECT item_key, read_at FROM inbox_reads`
      const dismissals = yield* sql<DismissRow>`SELECT item_key, dismissed_at FROM inbox_dismissals`
      const notices = yield* sql<{ readonly state: string }>`
        SELECT state FROM monitor_state WHERE namespace = ${NOTICE_NAMESPACE}`
      return {
        now,
        spaces,
        tasks,
        comments,
        approvals,
        failures,
        pauses,
        spacePauses,
        abandonedDeliveries,
        incidents,
        marks,
        dismissals,
        questions,
        planLimitNotice: notices[0]?.state
      }
    }).pipe(Effect.mapError(preserveInbox(operation, "Could not read Inbox data")))
}

const statedBlockReason = (raw: string | null): InboxTaskReason => {
  if (raw === null) return { kind: "none" }
  const text = raw.trim()
  return text === "" || text === OPEN_CARD_PARKED ? { kind: "none" } : { kind: "stated", text }
}

const observedWindow = Effect.map(DateTime.now, (observedAt) => ({
  now: DateTime.formatIso(observedAt),
  cutoff: DateTime.formatIso(DateTime.subtract(observedAt, { days: FAILURE_WINDOW_DAYS }))
}))

export const makeInboxStore = ({
  writer,
  reader
}: Pick<PersistenceDeps, "writer" | "reader">): InboxStore["Service"] => {
  const sql = writer.sql
  const readSnapshot = makeSnapshotLoader(reader)
  const readOpenAsks = makeOpenAsksLoader(reader)
  const loadSnapshot = makeSnapshotLoader(sql)

  const makeProjection = Effect.fn("SqliteInbox.makeProjection")(function* (
    operation: StoreOperation,
    snapshot: Snapshot
  ) {
    const spaceTitles = new Map(snapshot.spaces.map((s) => [s.space_id, s.name]))
    const marks = new Map(snapshot.marks.map((m) => [m.item_key, m.read_at]))
    const latestComments = new Map(snapshot.comments.map((c) => [c.item_id, c]))
    const dismissals = new Map(snapshot.dismissals.map((m) => [m.item_key, m.dismissed_at]))
    const shown = (item: InboxEntry): boolean => unread(item.at, dismissals.get(item.key))

    const tasks = snapshot.tasks.filter(
      (task): task is TaskRow & { readonly waiting_on: InboxBlockedTaskEntry["waitingOn"] } =>
        task.waiting_on === SPACE_TASK_WAITING_ON.you ||
        task.waiting_on === SPACE_TASK_WAITING_ON.external
    )
    if (tasks.length !== snapshot.tasks.length)
      return yield* storeError(operation, "storage", "Stored Inbox data is corrupt")

    const sortedBlocked = byRecency(
      tasks.map((task): InboxBlockedTaskEntry => {
        const comment = latestComments.get(task.item_id)
        const at = later(task.updated_at, comment?.created_at ?? null)
        const key = `task:${task.item_id}`
        return {
          source: "blocked_task",
          key,
          groupKey: `space:${task.space_id ?? "none"}`,
          at,
          counted: false,
          unread: unread(at, marks.get(key)),
          readAt: marks.get(key),
          space:
            task.space_id === null
              ? { kind: INBOX_SPACE.loose }
              : {
                  kind: INBOX_SPACE.space,
                  space_id: task.space_id,
                  title: spaceTitles.get(task.space_id) ?? ""
                },
          itemId: task.item_id,
          stableKey: task.stable_key,
          numbering:
            task.seq === null ? { kind: "unnumbered" } : { kind: "numbered", seq: task.seq },
          text: task.text,
          waitingOn: task.waiting_on,
          ask:
            comment === undefined
              ? { kind: "unasked" }
              : { kind: "asked", text: comment.body, at: comment.created_at },
          reason: statedBlockReason(task.block_reason)
        }
      })
    )
    const bySpace = new Map<
      string,
      { readonly space: InboxSpace; readonly items: Array<InboxBlockedTaskEntry> }
    >()
    for (const item of sortedBlocked.filter(shown)) {
      const entry = bySpace.get(item.groupKey)
      if (entry === undefined) bySpace.set(item.groupKey, { space: item.space, items: [item] })
      else entry.items.push(item)
    }
    const spaceGroups = [...bySpace.entries()]
      .map(([key, { space, items }]) =>
        group(key, space.kind === INBOX_SPACE.loose ? "No Space" : space.title, items, {
          kind: "space",
          space
        })
      )
      .sort((a, b) => timeValue(b.items[0]?.at ?? "") - timeValue(a.items[0]?.at ?? ""))

    const sortedApprovals = byRecency(
      snapshot.approvals.map((approval): InboxApprovalEntry => {
        const key = approvalKey(approval)
        return {
          source: "approval",
          key,
          groupKey: "approvals",
          at: approval.at,
          counted: true,
          unread: unread(approval.at, marks.get(key)),
          readAt: marks.get(key),
          approval
        }
      })
    )

    const failureItems = automationFailureEntries({
      failures: snapshot.failures,
      pauses: snapshot.pauses,
      spacePauses: snapshot.spacePauses,
      spaceTitles,
      marks
    })
    const abandonedItems = snapshot.abandonedDeliveries.map((row): InboxFailureEntry => {
      const key = `failure:workflow:${row.workflow_ref}:${row.attempt}`
      const title = row.space_id === null ? undefined : spaceTitles.get(row.space_id)
      const chat =
        row.chat_name === null || collapseWhitespace(row.chat_name).length === 0
          ? "its chat"
          : quoted(row.chat_name)
      const reason =
        row.last_error === null ? "no error was recorded" : failureCause(row.last_error)
      return {
        source: "failure",
        key,
        groupKey: "failures",
        at: row.settled_at,
        counted: true,
        unread: unread(row.settled_at, marks.get(key)),
        readAt: marks.get(key),
        space:
          row.space_id === null || title === undefined
            ? { kind: "loose" }
            : { kind: "space", space_id: row.space_id, title },
        origin: { kind: "workflow", workflow_ref: row.workflow_ref, run_id: row.origin_run_id },
        cause: `Workflow result never reached ${chat}: ${reason}`,
        runCount: 1,
        firstAt: row.settled_at,
        lastAt: row.settled_at,
        automationPaused: false
      }
    })
    const sortedFailures = byRecency([...failureItems, ...abandonedItems])
    const incidentItems = byRecency(
      snapshot.incidents.map((incident): InboxIncidentEntry => ({
        source: "incident",
        key: incident.incident_id,
        groupKey: "incidents",
        at: incident.created_at,
        counted: true,
        unread: unread(incident.created_at, marks.get(incident.incident_id)),
        readAt: marks.get(incident.incident_id),
        incidentId: incident.incident_id,
        code: incident.code,
        summary: incident.summary,
        deliveryId: incident.delivery_id,
        sourceRunId: incident.source_run_id
      }))
    )
    const planItems = yield* planLimitEntries(operation, snapshot.planLimitNotice, marks)
    const questionItems = byRecency(
      snapshot.questions.map((question): InboxQuestionEntry => ({
        source: "question",
        key: question.question_id,
        groupKey: "questions",
        at: question.created_at,
        counted: true,
        unread: unread(question.created_at, marks.get(question.question_id)),
        readAt: marks.get(question.question_id),
        question
      }))
    )

    const shownPlan = planItems.filter(shown)
    const shownQuestions = questionItems.filter(shown)
    const shownApprovals = sortedApprovals.filter(shown)
    const shownIncidents = incidentItems.filter(shown)
    const shownFailures = sortedFailures.filter(shown)
    const allItems: Array<InboxEntry> = [
      ...shownPlan,
      ...shownQuestions,
      ...sortedBlocked.filter(shown),
      ...shownApprovals,
      ...shownIncidents,
      ...shownFailures
    ]
    const groups: Array<InboxEntryGroup> = [
      ...(shownPlan.length === 0
        ? []
        : [group("limits", "Plan limit", shownPlan, { kind: "limits" })]),
      ...(shownQuestions.length === 0
        ? []
        : [group("questions", "Questions", shownQuestions, { kind: "questions" })]),
      ...spaceGroups,
      ...(shownApprovals.length === 0
        ? []
        : [group("approvals", "Approvals", shownApprovals, { kind: "approvals" })]),
      ...(shownIncidents.length === 0
        ? []
        : [group("incidents", "Delivery issues", shownIncidents, { kind: "incidents" })]),
      ...(shownFailures.length === 0
        ? []
        : [group("failures", "Failures", shownFailures, { kind: "failures" })])
    ]
    return {
      view: {
        generatedAt: snapshot.now,
        count: allItems.filter((item) => item.counted).length,
        unreadCount: allItems.filter((item) => item.counted && item.unread).length,
        totalItems: allItems.length,
        truncated: allItems.length > INBOX_ITEM_LIMIT,
        groups: capGroups(groups)
      },
      live: [
        ...planItems,
        ...questionItems,
        ...sortedBlocked,
        ...sortedApprovals,
        ...incidentItems,
        ...sortedFailures
      ].map((item) => ({ key: item.key, groupKey: item.groupKey }))
    }
  })

  return InboxStore.of({
    view: Effect.fn("SqliteInbox.view")(
      function* () {
        const { now, cutoff } = yield* observedWindow
        return (yield* makeProjection("view", yield* readSnapshot("view", now, cutoff))).view
      },
      Effect.mapError(preserveInbox("view", "Could not load Inbox"))
    ),
    openAsks: () => readOpenAsks("open_asks"),
    markRead: Effect.fn("SqliteInbox.markRead")(
      function* (request: InboxReadScope) {
        return yield* writer.transact(
          Effect.gen(function* () {
            const { now, cutoff } = yield* observedWindow
            const snapshot = yield* loadSnapshot("mark_read", now, cutoff)
            const projection = yield* makeProjection("mark_read", snapshot)
            const liveKeys = new Set(projection.live.map((item) => item.key))
            const requested = request.scope === INBOX_SCOPE.all ? [] : [...new Set(request.keys)]
            const keys = request.scope === INBOX_SCOPE.all ? [...liveKeys] : requested
            const unknown = requested.find((key) => !liveKeys.has(key))
            if (unknown !== undefined)
              return yield* storeError(
                "mark_read",
                "not_found",
                `Inbox item is no longer available: ${unknown}`
              )
            const stale = snapshot.marks.map((m) => m.item_key).filter((k) => !liveKeys.has(k))
            if (stale.length > 0)
              yield* sql`DELETE FROM inbox_reads WHERE item_key IN ${sql.in(stale)}`
            if (keys.length > 0)
              yield* sql`INSERT INTO inbox_reads ${sql.insert(keys.map((key) => ({ item_key: key, read_at: now })))}
                ON CONFLICT(item_key) DO UPDATE SET read_at = excluded.read_at`
            const marks = new Map(
              snapshot.marks
                .filter((m) => liveKeys.has(m.item_key))
                .map((m) => [m.item_key, m.read_at])
            )
            for (const key of keys) marks.set(key, now)
            return (yield* makeProjection("mark_read", {
              ...snapshot,
              marks: [...marks.entries()].map(([item_key, read_at]) => ({ item_key, read_at }))
            })).view
          })
        )
      },
      Effect.mapError(preserveInbox("mark_read", "Could not mark Inbox items read"))
    ),
    dismiss: Effect.fn("SqliteInbox.dismiss")(
      function* (request: InboxDismissScope) {
        return yield* writer.transact(
          Effect.gen(function* () {
            const { now, cutoff } = yield* observedWindow
            const snapshot = yield* loadSnapshot("dismiss", now, cutoff)
            const projection = yield* makeProjection("dismiss", snapshot)
            const liveKeys = new Set(projection.live.map((item) => item.key))
            const requested = request.scope === INBOX_SCOPE.items ? [...new Set(request.keys)] : []
            let keys = requested
            if (request.scope === INBOX_SCOPE.all) keys = [...liveKeys]
            else if (request.scope === INBOX_SCOPE.group)
              keys = projection.live
                .filter((i) => i.groupKey === request.groupKey)
                .map((i) => i.key)
            const unknown = requested.find((key) => !liveKeys.has(key))
            if (unknown !== undefined)
              return yield* storeError(
                "dismiss",
                "not_found",
                `Inbox item is no longer available: ${unknown}`
              )
            if (request.scope === INBOX_SCOPE.group && keys.length === 0)
              return yield* storeError(
                "dismiss",
                "not_found",
                `Inbox group is no longer available: ${request.groupKey}`
              )
            const stale = snapshot.dismissals.map((m) => m.item_key).filter((k) => !liveKeys.has(k))
            if (stale.length > 0)
              yield* sql`DELETE FROM inbox_dismissals WHERE item_key IN ${sql.in(stale)}`
            if (keys.length > 0)
              yield* sql`INSERT INTO inbox_dismissals ${sql.insert(keys.map((key) => ({ item_key: key, dismissed_at: now })))}
                ON CONFLICT(item_key) DO UPDATE SET dismissed_at = excluded.dismissed_at`
            const dismissals = new Map(
              snapshot.dismissals
                .filter((m) => liveKeys.has(m.item_key))
                .map((m) => [m.item_key, m.dismissed_at])
            )
            for (const key of keys) dismissals.set(key, now)
            return (yield* makeProjection("dismiss", {
              ...snapshot,
              dismissals: [...dismissals.entries()].map(([item_key, dismissed_at]) => ({
                item_key,
                dismissed_at
              }))
            })).view
          })
        )
      },
      Effect.mapError(preserveInbox("dismiss", "Could not dismiss Inbox items"))
    )
  })
}
