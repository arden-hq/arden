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
const AT = "2026-11-10T00:00:00.000Z"

const RETIRED_NOV_2026 = [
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
] as const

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

const buildAt229 = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:")
  for (const statement of baselineStatements) database.exec(statement)
  database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
  const through229 = migrations.filter((migration) => migration.version <= 229)
  for (const step of pendingMigrationSteps({ kind: "pending", from: BASELINE_VERSION }, through229))
    step.run(database)
  return database
}

const runFrom229 = (database: DatabaseSync): void => {
  const through230 = migrations.filter((migration) => migration.version <= 230)
  for (const step of pendingMigrationSteps({ kind: "pending", from: 229 }, through230))
    step.run(database)
}

const userVersion = (database: DatabaseSync): number =>
  Number(database.prepare("PRAGMA user_version").get()?.user_version)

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

  it("keeps user_version at 229 and leaves data_backfills untouched through runner.ts if any of the 13 checks fails", () => {
    const seedBackfills = (database: DatabaseSync, unfinished: string): void => {
      const insert = database.prepare(
        "INSERT INTO data_backfills (name, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?)"
      )
      for (const name of RETIRED_NOV_2026) insert.run(name, AT, AT, name === unfinished ? null : AT)
    }

    const failingSpaceWords = buildAt229()
    try {
      seedBackfills(failingSpaceWords, "space_words")
      failingSpaceWords.exec("PRAGMA foreign_keys = OFF")
      failingSpaceWords
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
           VALUES ('s1', 'm1', 1, 'tool', ?, ?)`
        )
        .run(JSON.stringify({ role: "tool", content: '{"desk_id":"d1"}' }), AT)
      failingSpaceWords.exec("PRAGMA foreign_keys = ON")

      expect(() => runFrom229(failingSpaceWords)).toThrow(/space_words conversion/)
      expect(userVersion(failingSpaceWords)).toBe(229)
      expect(failingSpaceWords.prepare("SELECT COUNT(*) AS n FROM data_backfills").get()).toEqual({
        n: RETIRED_NOV_2026.length
      })
    } finally {
      failingSpaceWords.close()
    }

    const failingFork = buildAt229()
    try {
      seedBackfills(failingFork, "session_fork_origin")
      failingFork
        .prepare(
          `INSERT INTO sessions (session_id, public_ref, name, metadata, started_at, last_activity)
           VALUES ('s-fork', 's-fork-ref', 'Fork', ?, ?, ?)`
        )
        .run(
          JSON.stringify({ fork_of: { source_session_id: "s-orig", through_sequence: 1 } }),
          AT,
          AT
        )

      expect(() => runFrom229(failingFork)).toThrow(/session_fork_origin conversion/)
      expect(userVersion(failingFork)).toBe(229)
      expect(failingFork.prepare("SELECT COUNT(*) AS n FROM data_backfills").get()).toEqual({
        n: RETIRED_NOV_2026.length
      })
    } finally {
      failingFork.close()
    }
  })

  it("allows finished databases that still contain intentionally skipped rows and drops the retired fork_origin index", () => {
    const database = buildAt229()
    try {
      const insert = database.prepare(
        "INSERT INTO data_backfills (name, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?)"
      )
      for (const name of RETIRED_NOV_2026) insert.run(name, AT, AT, AT)

      database.exec("PRAGMA foreign_keys = OFF")
      database
        .prepare(
          `INSERT INTO sessions (session_id, public_ref, name, metadata, started_at, last_activity)
           VALUES ('s-fork', 's-fork-ref', 'Fork', ?, ?, ?)`
        )
        .run(
          JSON.stringify({ fork_of: { source_session_id: "s-orig", through_sequence: 1 } }),
          AT,
          AT
        )
      database
        .prepare(
          `INSERT INTO sessions (session_id, public_ref, name, session_type, parent_session_id, parent_run_id, parent_tool_call_id, started_at, last_activity)
           VALUES ('s-orphan', 's-orphan-ref', 'Orphan', 'agent', 'missing-parent', 'missing-run', 'missing-call', ?, ?)`
        )
        .run(AT, AT)
      database
        .prepare(
          `INSERT INTO pending_approvals
           (run_id, session_id, tool_call_id, tool_name, action, scope, status, delivery_mode, requested_at)
           VALUES ('r-vis', 's-fork', 'tc-vis', 'file_write', 'approval', 'state_change', 'pending', 'pause', ?)`
        )
        .run(AT)
      database.exec("DELETE FROM pending_decision_visibility")
      database.exec("DELETE FROM pending_decision_visibility_unresolved")
      database
        .prepare(
          `INSERT INTO code_mode_scripts
           (script_ref, origin_session_ref, origin_run_id, origin_tool_call_id, profile_hash, status, version, attempt, auto_retries, created_at, updated_at, ended_at, progress_json)
           VALUES ('wf-skip', 's-fork-ref', 'r-vis', 'tc-vis', 'hash', 'succeeded', 1, 1, 0, ?, ?, ?, NULL)`
        )
        .run(AT, AT, AT)
      database
        .prepare(
          `INSERT INTO scheduled_tasks
           (task_id, automation_ref, name, prompt, handler, triggers, enabled, purpose, builtin, thread_id, context_mode, created_at, instruction_revision_id)
           VALUES ('auto-skip', 'auto-skip-ref', 'Broken', 'Do thing', 'agent', 'not-json', 1, 'user_automation', 0, 's-fork', 'fresh', ?, NULL)`
        )
        .run(AT)
      database
        .prepare(
          `INSERT OR IGNORE INTO automation_configuration_revisions (task_id, version, kind, state_json, recorded_at)
           VALUES ('auto-skip', 1, 'baseline', '{}', ?)`
        )
        .run(AT)
      database.exec("PRAGMA foreign_keys = ON")

      runFrom229(database)
      expect(userVersion(database)).toBe(230)
      expect(database.prepare("SELECT name FROM data_backfills").all()).toEqual([])
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'index' AND name = 'idx_sessions_fork_origin_backfill'"
          )
          .get()
      ).toBeUndefined()
    } finally {
      database.close()
    }
  })

  const clearUnlistedUploadQueue = (database: DatabaseSync): void => {
    database.exec("DELETE FROM chat_upload_unlisted")
  }

  it("avoids false positives on Check Zendesk and /uploads/example/a.png, rejects unindexed UUID uploads, and repairs active-chat desk_id left by finished space_words", () => {
    const harmless = buildAt229()
    try {
      harmless.exec("PRAGMA foreign_keys = OFF")
      harmless
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
           VALUES ('s1', 'm1', 1, 'user', ?, ?)`
        )
        .run(
          JSON.stringify({
            role: "user",
            content: "Check Zendesk on desktop and helpdesk at /uploads/example/a.png"
          }),
          AT
        )
      clearUnlistedUploadQueue(harmless)
      harmless.exec("PRAGMA foreign_keys = ON")

      runFrom229(harmless)
      expect(userVersion(harmless)).toBe(230)
    } finally {
      harmless.close()
    }

    const unindexedUpload = buildAt229()
    try {
      unindexedUpload.exec("PRAGMA foreign_keys = OFF")
      unindexedUpload
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
           VALUES ('s1', 'm1', 1, 'user', ?, ?)`
        )
        .run(
          JSON.stringify({
            role: "user",
            content: "See /uploads/11111111-1111-4111-8111-111111111111/a.png"
          }),
          AT
        )
      clearUnlistedUploadQueue(unindexedUpload)
      unindexedUpload.exec("PRAGMA foreign_keys = ON")

      expect(() => runFrom229(unindexedUpload)).toThrow(/chat_upload_messages conversion/)
      expect(userVersion(unindexedUpload)).toBe(229)
    } finally {
      unindexedUpload.close()
    }

    const activeDeskLeftover = buildAt229()
    try {
      const insert = activeDeskLeftover.prepare(
        "INSERT INTO data_backfills (name, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?)"
      )
      for (const name of RETIRED_NOV_2026) insert.run(name, AT, AT, AT)

      activeDeskLeftover.exec("PRAGMA foreign_keys = OFF")
      activeDeskLeftover
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
           VALUES ('s-active', 'm-desk', 1, 'tool', ?, ?),
                  ('s-active', 'm-zendesk', 2, 'user', ?, ?)`
        )
        .run(
          JSON.stringify({ role: "tool", content: '{"desk_id":"d1"}' }),
          AT,
          JSON.stringify({ role: "user", content: "Check Zendesk" }),
          AT
        )
      activeDeskLeftover.exec("PRAGMA foreign_keys = ON")

      runFrom229(activeDeskLeftover)
      expect(userVersion(activeDeskLeftover)).toBe(230)
      const rows = activeDeskLeftover
        .prepare("SELECT message_id, message_json FROM session_messages ORDER BY seq")
        .all() as ReadonlyArray<{ readonly message_id: string; readonly message_json: string }>
      expect(rows).toEqual([
        {
          message_id: "m-desk",
          message_json: JSON.stringify({ role: "tool", content: '{"space_id":"d1"}' })
        },
        {
          message_id: "m-zendesk",
          message_json: JSON.stringify({ role: "user", content: "Check Zendesk" })
        }
      ])
    } finally {
      activeDeskLeftover.close()
    }
  })

  it("retires key_message_copies and slim_tool_results in migration 239 when finished and blocks unfinished rows", () => {
    const buildAt238 = (): DatabaseSync => {
      const database = new DatabaseSync(":memory:")
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      const through238 = migrations.filter((migration) => migration.version <= 238)
      for (const step of pendingMigrationSteps(
        { kind: "pending", from: BASELINE_VERSION },
        through238
      ))
        step.run(database)
      return database
    }
    const runFrom238 = (database: DatabaseSync): void => {
      const through239 = migrations.filter((migration) => migration.version <= 239)
      for (const step of pendingMigrationSteps({ kind: "pending", from: 238 }, through239))
        step.run(database)
    }

    const unfinishedCopy = buildAt238()
    try {
      unfinishedCopy.exec("PRAGMA foreign_keys = OFF")
      unfinishedCopy
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
           VALUES ('s1', 'm1', 0, 'user', '{}', ?)`
        )
        .run(AT)
      unfinishedCopy
        .prepare(
          `INSERT INTO chat_idempotency_keys (session_id, client_id, request_hash, message_id, message_json, status, run_id, created_at, updated_at)
           VALUES ('s1', 'c1', 'h1', 'm1', '{"content":"copy"}', 'completed', 'r1', ?, ?)`
        )
        .run(AT, AT)
      unfinishedCopy.exec("PRAGMA foreign_keys = ON")

      expect(() => runFrom238(unfinishedCopy)).toThrow(/key_message_copies conversion/)
      expect(userVersion(unfinishedCopy)).toBe(238)
    } finally {
      unfinishedCopy.close()
    }

    const unfinishedTool = buildAt238()
    try {
      unfinishedTool.exec("PRAGMA foreign_keys = OFF")
      unfinishedTool
        .prepare(
          `INSERT INTO tool_calls (run_id, tool_call_id, session_id, tool_name, arguments_json, changes_state, status, result_json, started_at, ended_at)
           VALUES ('r1', 'tc1', 's1', 'shell', '{}', 0, 'completed', ?, ?, ?)`
        )
        .run(JSON.stringify({ content: "x".repeat(20_000), preview: "x" }), AT, AT)
      unfinishedTool.exec("PRAGMA foreign_keys = ON")

      expect(() => runFrom238(unfinishedTool)).toThrow(/slim_tool_results conversion/)
      expect(userVersion(unfinishedTool)).toBe(238)
    } finally {
      unfinishedTool.close()
    }

    const finished = buildAt238()
    try {
      const insert = finished.prepare(
        "INSERT INTO data_backfills (name, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?)"
      )
      insert.run("key_message_copies", AT, AT, AT)
      insert.run("slim_tool_results", AT, AT, AT)
      finished.exec("PRAGMA foreign_keys = OFF")
      finished
        .prepare(
          `INSERT INTO tool_calls (run_id, tool_call_id, session_id, tool_name, arguments_json, changes_state, status, result_json, started_at, ended_at)
           VALUES ('r1', 'tc1', 's1', 'shell', '{}', 0, 'completed', ?, ?, ?)`
        )
        .run(JSON.stringify({ unparseable: "x".repeat(20_000) }), AT, AT)
      finished.exec("PRAGMA foreign_keys = ON")

      runFrom238(finished)
      expect(userVersion(finished)).toBe(239)
      expect(finished.prepare("SELECT name FROM data_backfills").all()).toEqual([])
    } finally {
      finished.close()
    }
  })

  it("retires message_authors in migration 241 when finished and blocks unfinished user rows", () => {
    const buildAt240 = (): DatabaseSync => {
      const database = new DatabaseSync(":memory:")
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      const through240 = migrations.filter((migration) => migration.version <= 240)
      for (const step of pendingMigrationSteps(
        { kind: "pending", from: BASELINE_VERSION },
        through240
      ))
        step.run(database)
      return database
    }
    const runFrom240 = (database: DatabaseSync): void => {
      const through241 = migrations.filter((migration) => migration.version <= 241)
      for (const step of pendingMigrationSteps({ kind: "pending", from: 240 }, through241))
        step.run(database)
    }

    const unfinished = buildAt240()
    try {
      unfinished.exec("PRAGMA foreign_keys = OFF")
      unfinished
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at, author)
           VALUES ('s1', 'm1', 0, 'user', '{}', ?, NULL)`
        )
        .run(AT)
      unfinished.exec("PRAGMA foreign_keys = ON")

      expect(() => runFrom240(unfinished)).toThrow(/message_authors conversion/)
      expect(userVersion(unfinished)).toBe(240)
    } finally {
      unfinished.close()
    }

    const finished = buildAt240()
    try {
      finished
        .prepare(
          "INSERT INTO data_backfills (name, started_at, updated_at, finished_at) VALUES (?, ?, ?, ?)"
        )
        .run("message_authors", AT, AT, AT)

      runFrom240(finished)
      expect(userVersion(finished)).toBe(241)
      expect(finished.prepare("SELECT name FROM data_backfills").all()).toEqual([])
    } finally {
      finished.close()
    }
  })
})
