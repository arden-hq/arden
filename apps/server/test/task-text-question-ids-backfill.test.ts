import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { backfills } from "../src/persistence/sqlite/backfills/index.js"
import { initializeSchema } from "./fixtures/initialize-schema.js"

const ASKED = `question:${"a".repeat(64)}`
const GONE = `question:${"b".repeat(64)}`
const AT = "2026-11-28T00:00:00.000Z"

const task = (sql: SqlClient.SqlClient, itemId: string, state: unknown) =>
  sql`INSERT INTO space_tasks (item_id, space_id, stable_key, text, status, owner,
      created_at, updated_at, continuation_context)
    VALUES (${itemId}, NULL, ${itemId}, 'Task', 'open', 'worker', ${AT}, ${AT}, ${JSON.stringify(state)})`

describe("task text question ids backfill", () => {
  it("puts the question's words where Task text holds its raw id", async () => {
    const backfill = backfills.find((entry) => entry.name === "task_text_question_ids")
    if (backfill?.chunk === undefined) throw new Error("backfill missing")
    const chunk = backfill.chunk
    const stored = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* sql.unsafe("PRAGMA foreign_keys = OFF")
          yield* sql`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, created_at)
            VALUES (${ASKED}, 'run', 'call', ${JSON.stringify({ prompt: 'Which "visa" route?' })}, ${AT})`
          yield* task(sql, "moneybox", {
            next: [`Await Timur's answer to ${ASKED} covering visas.`, `Then check ${GONE}.`],
            done: ["Drafted the packet."]
          })
          yield* task(sql, "plain", { next: ["Nothing to change."] })
          yield* sql`UPDATE space_tasks SET body = ${`Waiting on ${ASKED}.`} WHERE item_id = 'plain'`
          yield* sql`INSERT INTO space_task_comments (item_id, author, body, created_at)
            VALUES ('plain', 'worker', ${`Asked ${ASKED}, then ${GONE}`}, ${AT})`
          yield* sql`INSERT INTO space_task_events (item_id, event_type, summary, created_at)
            VALUES ('plain', 'note', ${`Held for ${GONE}`}, ${AT})`
          const result = yield* chunk({ cursor: undefined, limit: 10 })
          const rows = yield* sql<{ readonly item_id: string; readonly state: string }>`
            SELECT item_id, continuation_context AS state FROM space_tasks ORDER BY item_id`
          const [body] = yield* sql<{ readonly body: string }>`
            SELECT body FROM space_tasks WHERE item_id = 'plain'`
          const [comment] = yield* sql<{ readonly body: string }>`
            SELECT body FROM space_task_comments WHERE item_id = 'plain'`
          const [event] = yield* sql<{ readonly summary: string }>`
            SELECT summary FROM space_task_events WHERE item_id = 'plain'`
          const left = yield* backfill.remaining
          return {
            result,
            rows,
            body: body?.body,
            comment: comment?.body,
            event: event?.summary,
            left
          }
        }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
      )
    )
    expect(stored.result).toEqual({ converted: 2, next: undefined })
    const moneybox = JSON.parse(stored.rows[0]?.state ?? "{}")
    expect(moneybox.next).toEqual([
      `Await Timur's answer to "Which "visa" route?" covering visas.`,
      "Then check an earlier question."
    ])
    expect(moneybox.done).toEqual(["Drafted the packet."])
    expect(JSON.parse(stored.rows[1]?.state ?? "{}")).toEqual({ next: ["Nothing to change."] })
    expect(stored.body).toBe('Waiting on "Which "visa" route?".')
    expect(stored.comment).toBe('Asked "Which "visa" route?", then an earlier question')
    expect(stored.event).toBe("Held for an earlier question")
    expect(stored.left).toBe(0)
  })
})
