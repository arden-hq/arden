import { Effect } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SqlClient } from "effect/unstable/sql"
import { isRecord } from "@arden-hq/std/json"
import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"

import { type AnyBackfill, type Backfill, checkBackfills } from "./backfill.js"
import { questionIds, withQuestionWords } from "../../work/question-words.js"
import { storedReadFormsBackfill } from "./stored-read-forms.js"
import { storedRefFormsBackfill } from "./stored-ref-forms.js"

const RAW_QUESTION_ID_BACKFILL = "task_text_question_ids"

const withQuestionWordsDeep = (value: unknown, prompts: ReadonlyMap<string, string>): unknown => {
  if (typeof value === "string") return withQuestionWords(value, prompts)
  if (Array.isArray(value)) return value.map((entry) => withQuestionWordsDeep(entry, prompts))
  if (isRecord(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, withQuestionWordsDeep(entry, prompts)])
    )
  return value
}

const TASK_TEXT_QUESTION_ID = "%question:%"

const questionPrompts = Effect.fn("TaskTextQuestionIds.prompts")(function* (
  sql: SqlClient.SqlClient,
  ids: ReadonlyArray<string>
) {
  if (ids.length === 0) return new Map<string, string>()
  const found = yield* sql<{ readonly question_id: string; readonly content: string }>`
    SELECT question_id, content FROM run_questions WHERE question_id IN ${sql.in(ids)}`
  return new Map(
    found.flatMap((question) => {
      const content = parseJsonTextOrUndefined(question.content)
      return isRecord(content) && typeof content["prompt"] === "string"
        ? [[question.question_id, content["prompt"]] as const]
        : []
    })
  )
})

const taskTextQuestionIdsBackfill: Backfill = {
  name: RAW_QUESTION_ID_BACKFILL,
  landed: "2026-11-28",
  chunk: Effect.fn("TaskTextQuestionIds.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const rows = yield* sql<{ readonly item_id: string }>`
      SELECT item_id FROM space_tasks
      WHERE item_id > ${cursor ?? ""} AND (
        continuation_context LIKE ${TASK_TEXT_QUESTION_ID} OR body LIKE ${TASK_TEXT_QUESTION_ID}
        OR EXISTS (SELECT 1 FROM space_task_comments AS comment
          WHERE comment.item_id = space_tasks.item_id AND comment.body LIKE ${TASK_TEXT_QUESTION_ID})
        OR EXISTS (SELECT 1 FROM space_task_events AS event
          WHERE event.item_id = space_tasks.item_id
            AND (event.summary LIKE ${TASK_TEXT_QUESTION_ID}
              OR event.result_summary LIKE ${TASK_TEXT_QUESTION_ID})))
      ORDER BY item_id LIMIT ${limit}`
    let converted = 0
    for (const row of rows) {
      const [task] = yield* sql<{
        readonly body: string | null
        readonly state: string | null
      }>`SELECT body, continuation_context AS state FROM space_tasks WHERE item_id = ${row.item_id}`
      const comments = yield* sql<{ readonly comment_id: number; readonly body: string }>`
        SELECT comment_id, body FROM space_task_comments
        WHERE item_id = ${row.item_id} AND body LIKE ${TASK_TEXT_QUESTION_ID}`
      const events = yield* sql<{
        readonly event_id: number
        readonly summary: string
        readonly result_summary: string | null
      }>`SELECT event_id, summary, result_summary FROM space_task_events
        WHERE item_id = ${row.item_id}
          AND (summary LIKE ${TASK_TEXT_QUESTION_ID} OR result_summary LIKE ${TASK_TEXT_QUESTION_ID})`
      const prompts = yield* questionPrompts(
        sql,
        questionIds(
          [
            task?.body ?? "",
            task?.state ?? "",
            ...comments.map((comment) => comment.body),
            ...events.flatMap((event) => [event.summary, event.result_summary ?? ""])
          ].join("\n")
        )
      )
      const state = task?.state == null ? undefined : parseJsonTextOrUndefined(task.state)
      const nextState =
        state === undefined ? undefined : JSON.stringify(withQuestionWordsDeep(state, prompts))
      if (task?.body != null && task.body.includes("question:"))
        yield* sql`UPDATE space_tasks SET body = ${withQuestionWords(task.body, prompts)}
          WHERE item_id = ${row.item_id}`
      if (nextState !== undefined && nextState !== task?.state)
        yield* sql`UPDATE space_tasks SET continuation_context = ${nextState}
          WHERE item_id = ${row.item_id}`
      for (const comment of comments)
        yield* sql`UPDATE space_task_comments SET body = ${withQuestionWords(comment.body, prompts)}
          WHERE comment_id = ${comment.comment_id}`
      for (const event of events)
        yield* sql`UPDATE space_task_events SET summary = ${withQuestionWords(event.summary, prompts)},
            result_summary = ${event.result_summary === null ? null : withQuestionWords(event.result_summary, prompts).slice(0, 500)}
          WHERE event_id = ${event.event_id}`
      converted += 1
    }
    return { converted, next: rows.length < limit ? undefined : rows.at(-1)?.item_id }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{ readonly finished_at: string | null }>`
      SELECT finished_at FROM data_backfills WHERE name = ${RAW_QUESTION_ID_BACKFILL}`
    if (state?.finished_at != null) return 0
    const [row] = yield* sql<{ readonly count: number }>`
      SELECT (SELECT COUNT(*) FROM space_tasks
          WHERE continuation_context LIKE ${TASK_TEXT_QUESTION_ID} OR body LIKE ${TASK_TEXT_QUESTION_ID})
        + (SELECT COUNT(*) FROM space_task_comments WHERE body LIKE ${TASK_TEXT_QUESTION_ID})
        + (SELECT COUNT(*) FROM space_task_events
          WHERE summary LIKE ${TASK_TEXT_QUESTION_ID} OR result_summary LIKE ${TASK_TEXT_QUESTION_ID}) AS count`
    return row?.count ?? 0
  })
}

const HANDOFF_ROLE_BACKFILL = "handoff_role"

const handoffRoleBackfill: Backfill = {
  name: HANDOFF_ROLE_BACKFILL,
  landed: "2026-11-30",
  chunk: Effect.fn("HandoffRole.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const after = Number(cursor ?? 0)
    const [window] = yield* sql<{ readonly last: number | null; readonly rows: number }>`
      SELECT max(message_rowid) AS last, count(*) AS rows FROM (
        SELECT message_rowid FROM session_messages WHERE message_rowid > ${after}
        ORDER BY message_rowid LIMIT ${limit})`
    const last = window?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const changed = yield* sql<{ readonly session_id: string }>`
      UPDATE session_messages
      SET role = ${ROLE.handoff},
          message_json = json_set(message_json, '$.role', ${ROLE.handoff}),
          search_text = NULL
      WHERE message_rowid > ${after} AND message_rowid <= ${last}
        AND role = ${ROLE.assistant}
        AND instr(message_json, '"session_handoff"') > 0
        AND json_valid(message_json)
        AND json_extract(message_json, '$.compaction.kind') = 'session_handoff'
      RETURNING session_id`
    const sessionIds = [...new Set(changed.map((row) => row.session_id))]
    if (sessionIds.length > 0) {
      yield* sql`
        UPDATE sessions
        SET visible_message_count = (
          SELECT COUNT(*) FROM session_messages AS m
          WHERE m.session_id = sessions.session_id
            AND (m.seq >= sessions.context_from_seq OR m.seq = sessions.context_head_seq)
            AND NOT EXISTS (
              SELECT 1 FROM session_context_hidden AS h
              WHERE h.session_id = m.session_id AND h.seq = m.seq
            )
            AND m.role NOT IN (${ROLE.system}, ${ROLE.developer}, ${ROLE.handoff})
            AND json_type(m.message_json, '$.forked_from') IS NOT 'text'
        )
        WHERE session_id IN ${sql.in(sessionIds)}`
    }
    return {
      converted: changed.length,
      next: (window?.rows ?? 0) < limit ? undefined : String(last)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly n: number }>`
      SELECT CASE WHEN state.finished_at IS NOT NULL THEN 0
        ELSE max(0, COALESCE((SELECT max(message_rowid) FROM session_messages), 0)
          - COALESCE(CAST(state.cursor AS INTEGER), 0)) END AS n
      FROM (SELECT 1) LEFT JOIN data_backfills AS state ON state.name = ${HANDOFF_ROLE_BACKFILL}`
    return row?.n ?? 0
  })
}

export const backfills: ReadonlyArray<AnyBackfill> = checkBackfills([
  taskTextQuestionIdsBackfill,
  storedRefFormsBackfill,
  storedReadFormsBackfill,
  handoffRoleBackfill
])
