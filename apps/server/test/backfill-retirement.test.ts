import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { retireBackfill } from "../src/persistence/migrations/retire-backfill.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { dataBackfillsSchemaSection } from "../src/persistence/schema/sections/data-backfills.js"
import { backfills } from "../src/persistence/sqlite/backfills/index.js"

const MAX_AGE_DAYS = 30
const DAY_MS = 24 * 60 * 60 * 1000

const databaseWith = (oldRows: number): DatabaseSync => {
  const database = new DatabaseSync(":memory:")
  for (const statement of dataBackfillsSchemaSection.statements) database.exec(statement)
  database.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, format INTEGER NOT NULL)")
  for (let row = 0; row < oldRows; row += 1)
    database.prepare("INSERT INTO notes (format) VALUES (1)").run()
  database
    .prepare(
      "INSERT INTO data_backfills (name, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?)"
    )
    .run("notes_format_two", "2026-11-01", "2026-11-01", oldRows === 0 ? "2026-11-01" : null)
  return database
}

const retirement = retireBackfill({
  version: 999,
  backfill: "notes_format_two",
  remaining: "SELECT 1 FROM notes WHERE format = 1"
})

describe("backfill retirement", () => {
  it("removes every backfill within 30 days of landing", () => {
    const now = Date.now()
    const overdue = backfills.flatMap((backfill) => {
      const age = Math.floor((now - Date.parse(`${backfill.landed}T00:00:00Z`)) / DAY_MS)
      return age > MAX_AGE_DAYS
        ? [`${backfill.name} (landed ${backfill.landed}, ${age} days ago)`]
        : []
    })
    expect(
      overdue,
      `Delete these backfills and add a retireBackfill migration (persistence/migrations/retire-backfill.ts) whose query finds rows they would still convert: ${overdue.join(", ")}`
    ).toEqual([])
  })

  it("lets a database that finished the conversion through and forgets the backfill", () => {
    const database = databaseWith(0)
    retirement.up(database)
    expect(database.prepare("SELECT COUNT(*) AS left FROM data_backfills").get()).toEqual({
      left: 0
    })
  })

  it("stops a database that still has rows the conversion never reached, and changes nothing", () => {
    const database = databaseWith(3)
    expect(() => retirement.up(database)).toThrow(/notes_format_two conversion/)
    expect(database.prepare("SELECT COUNT(*) AS left FROM data_backfills").get()).toEqual({
      left: 1
    })
  })

  it("retires all 13 November 2026 backfills when finished and stops on unconverted rows", () => {
    const retiredNames = [
      "session_fork_origin",
      "pending_decision_visibility_v2",
      "chat_upload_messages",
      "script_execution_progress",
      "message_turn_ids",
      "run_outcome",
      "automation_instruction_provenance",
      "space_task_revisions_baseline",
      "space_revisions_baseline_v2",
      "session_revisions_baseline_v2",
      "automation_configuration_revisions_baseline",
      "orphan_agent_sessions",
      "space_words"
    ]
    const buildAt229 = (): DatabaseSync => {
      const database = new DatabaseSync(":memory:")
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      const through229 = migrations.filter((migration) => migration.version <= 229)
      for (const step of pendingMigrationSteps(
        { kind: "pending", from: BASELINE_VERSION },
        through229
      ))
        step.run(database)
      return database
    }
    const retiredMigrations = migrations.filter(
      (migration) => migration.version >= 230 && migration.version <= 242
    )

    const finishedDb = buildAt229()
    try {
      const at = "2026-11-10T00:00:00.000Z"
      const insert = finishedDb.prepare(
        "INSERT INTO data_backfills (name, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?)"
      )
      for (const name of retiredNames) insert.run(name, at, at, at)
      finishedDb.exec("PRAGMA foreign_keys = OFF")
      finishedDb
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
           VALUES ('s1', 'm1', 1, 'user', ?, ?)`
        )
        .run(JSON.stringify({ role: "user", content: "zendesk and /uploads/not-a-uuid/a.png" }), at)
      finishedDb.exec("PRAGMA foreign_keys = ON")

      for (const step of pendingMigrationSteps({ kind: "pending", from: 229 }, retiredMigrations))
        step.run(finishedDb)
      expect(finishedDb.prepare("SELECT name FROM data_backfills").all()).toEqual([])
    } finally {
      finishedDb.close()
    }

    const unfinishedSpaceWords = buildAt229()
    try {
      const at = "2026-11-10T00:00:00.000Z"
      unfinishedSpaceWords.exec("PRAGMA foreign_keys = OFF")
      unfinishedSpaceWords
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
           VALUES ('s1', 'm1', 1, 'tool', ?, ?)`
        )
        .run(JSON.stringify({ role: "tool", content: '{"desk_id":"d1"}' }), at)
      unfinishedSpaceWords.exec("PRAGMA foreign_keys = ON")
      const retireSpaceWords = retiredMigrations.find((m) => m.version === 242)
      expect(() => retireSpaceWords?.up(unfinishedSpaceWords)).toThrow(/space_words conversion/)
    } finally {
      unfinishedSpaceWords.close()
    }

    const unfinishedFork = buildAt229()
    try {
      const at = "2026-11-10T00:00:00.000Z"
      unfinishedFork
        .prepare(
          `INSERT INTO sessions (session_id, public_ref, name, metadata, started_at, last_activity)
           VALUES ('s-fork', 's-fork-ref', 'Fork', ?, ?, ?)`
        )
        .run(
          JSON.stringify({ fork_of: { source_session_id: "s-orig", through_sequence: 1 } }),
          at,
          at
        )
      const retireFork = retiredMigrations.find((m) => m.version === 230)
      expect(() => retireFork?.up(unfinishedFork)).toThrow(/session_fork_origin conversion/)
    } finally {
      unfinishedFork.close()
    }
  })
})
