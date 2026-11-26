import type { TodoListItem } from "@arden-hq/protocol"
import { TodoListItemSchema } from "@arden-hq/protocol/effect/common"
import { Effect, Schema } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import { originalRequest, taskWords } from "../todos/items.js"
import { decodeJson } from "./json.js"

const TodoItemsSchema = Schema.Array(TodoListItemSchema)

export const readRunPlan = Effect.fn("Work.readRunPlan")(function* (
  sql: SqlClient.SqlClient,
  runId: string
) {
  const rows = yield* sql<{ readonly items_json: string }>`
    SELECT todo.items_json FROM session_todos AS todo
    JOIN chat_runs AS run ON run.session_id = todo.session_id
    WHERE run.run_id = ${runId}
    ORDER BY todo.edited DESC LIMIT 1`
  if (rows[0] === undefined) return undefined
  return yield* decodeJson(TodoItemsSchema, rows[0].items_json).pipe(
    Effect.map((items): ReadonlyArray<TodoListItem> | undefined => items),
    Effect.orElseSucceed(() => undefined)
  )
})

const readRequestRow = Effect.fn("Work.readRequestRow")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const rows = yield* sql<{
    readonly text: string
    readonly body: string | null
    readonly original_body: string | null
    readonly origin_message_id: string | null
    readonly origin_text: string | null
  }>`
    SELECT task.text, task.body, task.original_body, task.origin_message_id,
      (SELECT message.search_text FROM space_task_sources AS source
        JOIN session_messages AS message
          ON message.session_id = json_extract(source.source, '$.session_id')
        WHERE source.item_id = task.item_id AND json_extract(source.source, '$.kind') = 'chat'
          AND message.message_id = task.origin_message_id
        LIMIT 1) AS origin_text
    FROM space_tasks AS task WHERE task.item_id = ${itemId}`
  return rows[0]
})

export const readTaskIntent = Effect.fn("Work.readTaskIntent")(function* (
  sql: SqlClient.SqlClient,
  itemId: string
) {
  const row = yield* readRequestRow(sql, itemId)
  return row === undefined ? undefined : { asked: originalRequest(row).text, now: taskWords(row) }
})
