import { Effect, Option, Schema } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { SqlClient } from "effect/unstable/sql"
import { isRecord } from "@arden-hq/std/json"
import { parseJsonTextOrUndefined } from "@arden-hq/protocol/common"

import {
  PersistedToolResultSchema,
  publishLargeToolResult,
  STORED_RESULT_INLINE_BYTES,
  storedResultJson
} from "../tool-rows.js"
import { MESSAGE_AUTHOR, messageAuthor } from "../../transcript/model.js"
import { ToolResultObjects } from "../../managed-output/tool-result-objects.js"
import {
  type AnyBackfill,
  type Backfill,
  checkBackfills,
  type PreparedBackfill
} from "./backfill.js"
import { questionIds, withQuestionWords } from "../../work/question-words.js"
import { storedReadFormsBackfill } from "./stored-read-forms.js"
import { storedRefFormsBackfill } from "./stored-ref-forms.js"

const MESSAGE_AUTHORS_BACKFILL = "message_authors"

const proofKey = (
  author: typeof MESSAGE_AUTHOR.owner | typeof MESSAGE_AUTHOR.answer,
  message: Readonly<Record<string, unknown>>,
  messageId: string
): string => {
  if (author === MESSAGE_AUTHOR.owner)
    return `turn:${typeof message.turn_id === "string" ? message.turn_id : messageId}`
  const answer = message.question_answer
  return `question:${isRecord(answer) && typeof answer.question_id === "string" ? answer.question_id : ""}`
}

const ownerProofs = Effect.fn("MessageAuthors.ownerProofs")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const rows = yield* sql<{ readonly proof: string }>`
    WITH RECURSIVE chats(chat) AS (
      SELECT ${sessionId}
      UNION SELECT json_extract(branch.metadata, '$.fork_origin.sourceSessionId')
      FROM chats JOIN sessions AS branch ON branch.session_id = chats.chat)
    SELECT 'turn:' || json_extract(run.metadata_json, '$.turn_id') AS proof
    FROM chats JOIN chat_runs AS run ON run.session_id = chats.chat
    WHERE json_extract(run.metadata_json, '$.run_context.origin.kind') = 'chat'
      AND json_extract(run.metadata_json, '$.turn_id') IS NOT NULL
    UNION SELECT 'question:' || question.question_id
    FROM chats JOIN chat_runs AS run ON run.session_id = chats.chat
    JOIN run_questions AS question ON question.run_id = run.run_id
    WHERE question.resolution IS NOT NULL`
  return new Set(rows.map((row) => row.proof))
})

const messageAuthorsBackfill: Backfill = {
  name: MESSAGE_AUTHORS_BACKFILL,
  landed: "2026-11-16",
  chunk: Effect.fn("MessageAuthors.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const after = Number(cursor ?? 0)
    const [window] = yield* sql<{ readonly last: number | null; readonly rows: number }>`
      SELECT max(message_rowid) AS last, count(*) AS rows FROM (
        SELECT message_rowid FROM session_messages WHERE message_rowid > ${after}
        ORDER BY message_rowid LIMIT ${limit})`
    const last = window?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const unset = yield* sql<{
      readonly message_rowid: number
      readonly session_id: string
      readonly message_id: string
      readonly message_json: string
    }>`SELECT message_rowid, session_id, message_id, message_json FROM session_messages
      WHERE message_rowid > ${after} AND message_rowid <= ${last}
        AND role = ${ROLE.user} AND author IS NULL`
    const proofs = new Map<string, ReadonlySet<string>>()
    for (const row of unset) {
      const message = parseJsonTextOrUndefined(row.message_json)
      const marked = (isRecord(message) ? messageAuthor(message) : null) ?? MESSAGE_AUTHOR.unknown
      let author = marked
      if (
        isRecord(message) &&
        (marked === MESSAGE_AUTHOR.owner || marked === MESSAGE_AUTHOR.answer)
      ) {
        const known = proofs.get(row.session_id) ?? (yield* ownerProofs(sql, row.session_id))
        proofs.set(row.session_id, known)
        if (!known.has(proofKey(marked, message, row.message_id))) author = MESSAGE_AUTHOR.unknown
      }
      yield* sql`UPDATE session_messages SET author = ${author} WHERE message_rowid = ${row.message_rowid}`
    }
    return { converted: unset.length, next: (window?.rows ?? 0) < limit ? undefined : String(last) }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [row] = yield* sql<{ readonly n: number }>`
      SELECT CASE WHEN state.finished_at IS NOT NULL THEN 0
        ELSE max(0, COALESCE((SELECT max(message_rowid) FROM session_messages), 0)
          - COALESCE(CAST(state.cursor AS INTEGER), 0)) END AS n
      FROM (SELECT 1) LEFT JOIN data_backfills AS state ON state.name = ${MESSAGE_AUTHORS_BACKFILL}`
    return row?.n ?? 0
  })
}

const decodeResult = Schema.decodeUnknownOption(Schema.fromJsonString(PersistedToolResultSchema))

const swapRows = Effect.fn("ToolResults.slimBackfillSwap")(function* (
  swaps: ReadonlyArray<{ readonly rowKey: number; readonly from: string; readonly to: string }>
) {
  const sql = yield* SqlClient.SqlClient
  let converted = 0
  for (const swap of swaps) {
    const changed = yield* sql`UPDATE tool_calls SET result_json = ${swap.to}
      WHERE rowid = ${swap.rowKey} AND result_json = ${swap.from} RETURNING rowid`
    converted += changed.length
  }
  return converted
})

const slimToolResultsBackfill: PreparedBackfill = {
  name: "slim_tool_results",
  landed: "2026-11-13",
  prepare: Effect.fn("ToolResults.slimBackfillPrepare")(function* ({ cursor, limit, reader }) {
    if ((yield* ToolResultObjects) === undefined)
      return Effect.succeed({ converted: 0, next: undefined })
    const after = cursor === undefined ? 0 : Number(cursor)
    const rows = yield* reader<{
      readonly row_key: number
      readonly session_id: string
      readonly tool_name: string
      readonly tool_call_id: string
      readonly result_json: string
    }>`SELECT rowid AS row_key, session_id, tool_name, tool_call_id, result_json FROM tool_calls
      WHERE rowid > ${after} AND octet_length(result_json) > ${STORED_RESULT_INLINE_BYTES}
        AND json_type(result_json, '$.stored_result') IS NULL ORDER BY rowid LIMIT ${limit}`
    const swaps: Array<{ readonly rowKey: number; readonly from: string; readonly to: string }> = []
    for (const row of rows) {
      const result = Option.getOrUndefined(decodeResult(row.result_json))
      if (result === undefined) continue
      const published = yield* publishLargeToolResult(
        { sessionId: row.session_id, toolName: row.tool_name, toolCallId: row.tool_call_id },
        result
      )
      if (published === undefined) continue
      swaps.push({
        rowKey: row.row_key,
        from: row.result_json,
        to: yield* storedResultJson(result, published)
      })
    }
    const last = rows.at(-1)
    const next = rows.length < limit || last === undefined ? undefined : String(last.row_key)
    return swapRows(swaps).pipe(Effect.map((converted) => ({ converted, next })))
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{ readonly cursor: string | null }>`
      SELECT cursor FROM data_backfills WHERE name = 'slim_tool_results'`
    const [top] = yield* sql<{
      readonly top: number | null
    }>`SELECT max(rowid) AS top FROM tool_calls`
    return Math.max(0, (top?.top ?? 0) - Number(state?.cursor ?? 0))
  })
}

const KEY_MESSAGE_COPIES_BACKFILL = "key_message_copies"

const keyMessageCopiesBackfill: Backfill = {
  name: KEY_MESSAGE_COPIES_BACKFILL,
  landed: "2026-11-13",
  chunk: Effect.fn("KeyMessageCopies.backfillChunk")(function* ({ cursor, limit }) {
    const sql = yield* SqlClient.SqlClient
    const after = cursor === undefined ? 0 : Number(cursor)
    const [window] = yield* sql<{ readonly last: number | null; readonly keys: number }>`
      SELECT max(rowid) AS last, count(*) AS keys FROM (
        SELECT rowid FROM chat_idempotency_keys WHERE rowid > ${after} ORDER BY rowid LIMIT ${limit})`
    const last = window?.last ?? undefined
    if (last === undefined) return { converted: 0, next: undefined }
    const released = yield* sql<{ readonly rowid: number }>`
      UPDATE chat_idempotency_keys SET message_json = NULL
      WHERE rowid > ${after} AND rowid <= ${last} AND message_json IS NOT NULL
        AND EXISTS (SELECT 1 FROM session_messages AS transcript
          WHERE transcript.session_id = chat_idempotency_keys.session_id
            AND transcript.message_id = chat_idempotency_keys.message_id)
      RETURNING rowid`
    return {
      converted: released.length,
      next: (window?.keys ?? 0) < limit ? undefined : String(last)
    }
  }),
  remaining: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const [state] = yield* sql<{
      readonly cursor: string | null
      readonly finished_at: string | null
    }>`
      SELECT cursor, finished_at FROM data_backfills WHERE name = ${KEY_MESSAGE_COPIES_BACKFILL}`
    if (state?.finished_at != null) return 0
    const [row] = yield* sql<{ readonly top: number | null }>`
      SELECT max(rowid) AS top FROM chat_idempotency_keys`
    return Math.max(0, (row?.top ?? 0) - Number(state?.cursor ?? 0))
  })
}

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
  keyMessageCopiesBackfill,
  slimToolResultsBackfill,
  messageAuthorsBackfill,
  taskTextQuestionIdsBackfill,
  storedRefFormsBackfill,
  storedReadFormsBackfill,
  handoffRoleBackfill
])
