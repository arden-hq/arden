import type { ChatProjectionEvent, TodoListItem } from "@arden-hq/protocol"
import {
  SESSION_TODO,
  TODO_STATUS,
  type SetTodoOverrideRequest
} from "@arden-hq/protocol/sessions/todos"
import {
  SetTodoOverrideRequestSchema,
  TodoSnapshotSchema
} from "@arden-hq/protocol/effect/sessions/todos"
import { TodoListItemSchema } from "@arden-hq/protocol/effect/common"
import { DateTime, Effect, Schema } from "effect"
import { TodoStore, TodoStoreError } from "../todos/store.js"
import { assignTodoIds, explanationOf, explanationText } from "../todos/items.js"
import { decodeJson, encodeJson } from "./json.js"
import { IdGenerator, type PersistenceDeps } from "./deps.js"

interface TodoRow {
  readonly items_json: string
  readonly explanation: string | null
  readonly updated_at: string
}

const TodoItemsSchema = Schema.Array(TodoListItemSchema)
type TodoOp = TodoStoreError["operation"]

const todoError = (
  operation: TodoOp,
  reason: TodoStoreError["reason"],
  message: string,
  sessionId?: string,
  cause?: unknown
): TodoStoreError =>
  new TodoStoreError({
    operation,
    reason,
    message,
    ...(sessionId === undefined ? {} : { sessionId }),
    ...(cause === undefined ? {} : { cause })
  })

const preserve = (operation: TodoOp, id: string, message: string) => (cause: unknown) =>
  cause instanceof TodoStoreError ? cause : todoError(operation, "storage", message, id, cause)

const sessionId = (value: string, operation: TodoOp) =>
  Schema.decodeUnknownEffect(Schema.NonEmptyString)(value).pipe(
    Effect.mapError((cause) =>
      todoError(operation, "invalid", "Session id must not be empty", undefined, cause)
    )
  )

const decodeSnapshot = (
  row: TodoRow,
  operation: "get" | "set_agent" | "set_override",
  id: string
) =>
  decodeJson(TodoItemsSchema, row.items_json).pipe(
    Effect.flatMap((items) =>
      Schema.decodeUnknownEffect(TodoSnapshotSchema)({
        items,
        explanation: explanationOf(row.explanation),
        updated_at: row.updated_at
      })
    ),
    Effect.mapError((cause) =>
      todoError(operation, "storage", "Stored todo snapshot is corrupt", id, cause)
    )
  )

const lifecycle = (id: string, cleared: boolean) => ({
  status: cleared ? ("cleared" as const) : ("noop" as const),
  session_id: id
})

export const makeTodoStore = ({
  writer,
  chatEvents
}: Pick<PersistenceDeps, "writer" | "chatEvents">): TodoStore["Service"] => {
  const sql = writer.sql

  const identified = Effect.fn("SqliteTodoStore.identified")(function* (
    id: string,
    items: SetTodoOverrideRequest["items"]
  ) {
    const rows = yield* sql<{ readonly items_json: string }>`
      SELECT items_json FROM session_todos WHERE session_id = ${id} ORDER BY edited DESC LIMIT 1`
    const previous =
      rows[0] === undefined
        ? []
        : yield* decodeJson(TodoItemsSchema, rows[0].items_json).pipe(
            Effect.orElseSucceed(() => [])
          )
    const ids = yield* IdGenerator
    return assignTodoIds({ previous, next: items, newId: ids.next })
  })

  return TodoStore.of({
    get: Effect.fn("SqliteTodoStore.get")(function* (value) {
      const id = yield* sessionId(value, "get")
      const rows = yield* sql<TodoRow & { readonly edited: number }>`
        SELECT items_json, explanation, updated_at, edited FROM session_todos
        WHERE session_id = ${id} ORDER BY edited DESC LIMIT 1`.pipe(
        Effect.mapError(preserve("get", id, "Could not read session todo"))
      )
      const row = rows[0]
      if (row === undefined) return { kind: SESSION_TODO.none }
      const snapshot = yield* decodeSnapshot(row, "get", id)
      return { ...snapshot, kind: SESSION_TODO.list, edited: row.edited !== 0 }
    }),
    getOverride: Effect.fn("SqliteTodoStore.getOverride")(function* (value) {
      const id = yield* sessionId(value, "get")
      const rows = yield* sql<TodoRow>`
        SELECT items_json, explanation, updated_at FROM session_todos
        WHERE session_id = ${id} AND edited = 1`.pipe(
        Effect.mapError(preserve("get", id, "Could not read session todo override"))
      )
      return rows[0] === undefined ? null : yield* decodeSnapshot(rows[0], "get", id)
    }),
    setAgent: Effect.fn("SqliteTodoStore.setAgent")(function* (value, runId, toolCallId, request) {
      const id = yield* sessionId(value, "set_agent")
      const [input, validRunId, validToolCallId] = yield* Effect.all([
        Schema.decodeUnknownEffect(SetTodoOverrideRequestSchema)(request),
        Schema.decodeUnknownEffect(Schema.NonEmptyString)(runId),
        Schema.decodeUnknownEffect(Schema.NonEmptyString)(toolCallId)
      ]).pipe(
        Effect.mapError((cause) =>
          todoError("set_agent", "invalid", "Invalid agent todo update", id, cause)
        )
      )
      const completed = input.items.every((item) => item.status === TODO_STATUS.completed)
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const sessions = yield* sql<{ readonly session_id: string }>`
              SELECT session_id FROM sessions WHERE session_id = ${id} LIMIT 1`
            if (sessions.length === 0)
              return yield* todoError("set_agent", "not_found", "Session not found", id)
            const items: ReadonlyArray<TodoListItem> = yield* identified(id, input.items)
            const itemsJson = yield* encodeJson(TodoItemsSchema, items).pipe(
              Effect.mapError((cause) =>
                todoError("set_agent", "invalid", "Agent todo items cannot be encoded", id, cause)
              )
            )
            const updatedAt = DateTime.formatIso(yield* DateTime.now)
            yield* completed
              ? sql`DELETE FROM session_todos WHERE session_id = ${id}`
              : sql`DELETE FROM session_todos WHERE session_id = ${id} AND edited = 1`
            if (!completed) {
              yield* sql`
                INSERT INTO session_todos (session_id, edited, items_json, explanation, updated_at)
                VALUES (${id}, 0, ${itemsJson}, ${explanationText(input.explanation)}, ${updatedAt})
                ON CONFLICT(session_id, edited) DO UPDATE SET
                  items_json = excluded.items_json,
                  explanation = excluded.explanation,
                  updated_at = excluded.updated_at`
            }
            const snapshot = yield* Schema.decodeUnknownEffect(TodoSnapshotSchema)({
              items,
              explanation: input.explanation,
              updated_at: updatedAt
            })
            yield* chatEvents.appendInTransaction({
              sessionId: id,
              events: [
                {
                  event: {
                    type: "todo_updated",
                    run_id: validRunId,
                    tool_call_id: validToolCallId,
                    explanation: input.explanation,
                    items
                  } satisfies ChatProjectionEvent
                }
              ]
            })
            return snapshot
          })
        )
        .pipe(Effect.mapError(preserve("set_agent", id, "Could not complete agent todo update")))
    }),
    setOverride: Effect.fn("SqliteTodoStore.setOverride")(function* (value, request) {
      const id = yield* sessionId(value, "set_override")
      const input = yield* Schema.decodeUnknownEffect(SetTodoOverrideRequestSchema)(request).pipe(
        Effect.mapError((cause) =>
          todoError("set_override", "invalid", "Invalid todo override", id, cause)
        )
      )
      return yield* writer
        .transact(
          Effect.gen(function* () {
            const items = yield* identified(id, input.items)
            const itemsJson = yield* encodeJson(TodoItemsSchema, items).pipe(
              Effect.mapError((cause) =>
                todoError(
                  "set_override",
                  "invalid",
                  "Todo override items cannot be encoded",
                  id,
                  cause
                )
              )
            )
            const updatedAt = DateTime.formatIso(yield* DateTime.now)
            const rows = yield* sql<TodoRow>`
              INSERT INTO session_todos (session_id, edited, items_json, explanation, updated_at)
              SELECT ${id}, 1, ${itemsJson}, ${explanationText(input.explanation)}, ${updatedAt}
              FROM sessions WHERE session_id = ${id}
              ON CONFLICT(session_id, edited) DO UPDATE SET
                items_json = excluded.items_json,
                explanation = excluded.explanation,
                updated_at = excluded.updated_at
              RETURNING items_json, explanation, updated_at`
            const row = rows[0]
            if (row !== undefined) return yield* decodeSnapshot(row, "set_override", id)
            return yield* todoError("set_override", "not_found", "Session not found", id)
          })
        )
        .pipe(
          Effect.mapError(preserve("set_override", id, "Could not complete todo override write"))
        )
    }),
    clear: Effect.fn("SqliteTodoStore.clear")(function* (value) {
      const id = yield* sessionId(value, "clear")
      return yield* writer
        .transact(
          sql<{ readonly session_id: string }>`
            DELETE FROM session_todos WHERE session_id = ${id} RETURNING session_id`.pipe(
            Effect.map((rows) => lifecycle(id, rows.length > 0))
          )
        )
        .pipe(Effect.mapError(preserve("clear", id, "Could not complete todo clear")))
    }),
    clearOverride: Effect.fn("SqliteTodoStore.clearOverride")(function* (value) {
      const id = yield* sessionId(value, "clear_override")
      const rows = yield* sql<{ readonly session_id: string }>`
        DELETE FROM session_todos WHERE session_id = ${id} AND edited = 1 RETURNING session_id`.pipe(
        Effect.mapError(preserve("clear_override", id, "Could not clear todo override"))
      )
      return lifecycle(id, rows.length > 0)
    })
  })
}
