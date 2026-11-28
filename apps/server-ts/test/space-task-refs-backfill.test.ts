import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { namedPublicRef } from "../src/persistence/public-ref.js"
import { backfills } from "../src/persistence/sqlite/backfills/index.js"
import { initializeSchema } from "./fixtures/initialize-schema.js"

const AT = "2026-11-28T00:00:00.000Z"
const REF = /^[a-z0-9-]+~[a-z0-9]{6,12}$/

const chunkOf = (name: string) => {
  const backfill = backfills.find((entry) => entry.name === name)
  if (backfill?.chunk === undefined) throw new Error(`backfill ${name} missing`)
  return backfill.chunk
}

const insertSpace = (sql: SqlClient.SqlClient, id: string, name: string, ref?: string) =>
  sql`INSERT INTO spaces (space_id, space_ref, name, name_key, created_at, updated_at)
    VALUES (${id}, ${ref ?? null}, ${name}, ${name.toLowerCase()}, ${AT}, ${AT})`

const insertTask = (sql: SqlClient.SqlClient, id: string, text: string, ref?: string) =>
  sql`INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner,
      created_at, updated_at)
    VALUES (${id}, ${ref ?? null}, NULL, ${id}, ${text}, 'open', 'worker', ${AT}, ${AT})`

describe("space and task ref backfills", () => {
  it("mint a unique ref for every row without one and leave minted refs alone", async () => {
    const stored = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* insertSpace(sql, "0b9f4d1e-1111-4111-8111-000000000001", "Visa")
          yield* insertSpace(
            sql,
            "0b9f4d1e-1111-4111-8111-000000000002",
            "Job search",
            "kept~abc123"
          )
          yield* insertTask(sql, "work:none:draft-cv", "Draft the CV")
          yield* insertTask(sql, "work:none:draft-cv:2", "Draft the CV")
          yield* insertTask(sql, "work:none:kept", "Kept", "kept-task~zzzzzz")
          const spaces = yield* chunkOf("space_refs")({ cursor: undefined, limit: 10 })
          const tasks = yield* chunkOf("task_refs")({ cursor: undefined, limit: 10 })
          const spaceRows = yield* sql<{ readonly space_id: string; readonly space_ref: string }>`
            SELECT space_id, space_ref FROM spaces WHERE kind = 'ordinary' ORDER BY space_id`
          const taskRows = yield* sql<{ readonly item_id: string; readonly task_ref: string }>`
            SELECT item_id, task_ref FROM space_tasks ORDER BY item_id`
          const again = yield* chunkOf("task_refs")({ cursor: undefined, limit: 10 })
          return { spaces, tasks, spaceRows, taskRows, again }
        }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
      )
    )
    expect(stored.spaces.converted).toBeGreaterThanOrEqual(2)
    expect(stored.tasks.converted).toBe(2)
    expect(stored.again.converted).toBe(0)
    expect(stored.spaceRows[0]?.space_ref).toBe(
      namedPublicRef("Visa", "0b9f4d1e-1111-4111-8111-000000000001")
    )
    expect(stored.spaceRows[1]?.space_ref).toBe("kept~abc123")
    const refs = stored.taskRows.map((row) => row.task_ref)
    expect(refs.every((ref) => REF.test(ref))).toBe(true)
    expect(new Set(refs).size).toBe(3)
    expect(refs).toContain("kept-task~zzzzzz")
  })

  it("mints again with a longer suffix when the first ref is taken", async () => {
    const taken = namedPublicRef("Draft the CV", "work:none:draft-cv")
    const stored = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* insertTask(sql, "work:none:other", "Other", taken)
          yield* insertTask(sql, "work:none:draft-cv", "Draft the CV")
          yield* chunkOf("task_refs")({ cursor: undefined, limit: 10 })
          const [row] = yield* sql<{ readonly task_ref: string }>`
            SELECT task_ref FROM space_tasks WHERE item_id = 'work:none:draft-cv'`
          return row?.task_ref
        }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
      )
    )
    expect(stored).toBe(namedPublicRef("Draft the CV", "work:none:draft-cv", 8))
    expect(stored).not.toBe(taken)
    expect(stored?.split("~")[1]).toHaveLength(8)
  })

  it("refuses a second row with the same ref", async () => {
    const outcome = await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          yield* initializeSchema(sql)
          yield* insertTask(sql, "a", "A", "same~000000")
          return yield* insertTask(sql, "b", "B", "same~000000").pipe(Effect.exit)
        }).pipe(Effect.provide(SqliteClient.layer({ filename: ":memory:" })))
      )
    )
    expect(outcome._tag).toBe("Failure")
  })
})
