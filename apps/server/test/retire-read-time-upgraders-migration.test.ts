import { RESTART_INTERRUPTION } from "@arden-hq/protocol/chat"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"

const AT = "2026-11-28T10:00:00.000Z"

const runUpTo = (database: DatabaseSync, from: number, maxVersion: number): void => {
  const subset = migrations.filter((migration) => migration.version <= maxVersion)
  try {
    for (const step of pendingMigrationSteps({ kind: "pending", from }, subset)) step.run(database)
  } finally {
    database.exec("PRAGMA foreign_keys = ON")
  }
}

describe("0215 retire_read_time_upgraders migration", () => {
  it("writes today's marks, model roles and restart words, and drops the fork_of trigger path", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runUpTo(database, BASELINE_VERSION, 214)
      database.exec(`INSERT INTO spaces (space_id, name, name_key, created_at, updated_at, mark)
        VALUES ('a', 'A', 'a', '${AT}', '${AT}', '{"colour":"white","medium":"ink","zoom":1,"aberration":0,"focus":0}'),
               ('b', 'B', 'b', '${AT}', '${AT}', '{"colour":null,"medium":"swell","zoom":1,"aberration":0,"focus":0}')`)
      database.exec(`UPDATE model_settings SET settings_json =
        '{"chatModelId":"m","roleOverrides":{"workflow":{"modelId":null,"reasoningEffort":null},"memory":{"modelId":"mem","reasoningEffort":"low"},"auxiliary":{"modelId":"aux","reasoningEffort":null}}}'`)
      database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
        VALUES ('chat-1', 'chat~one', '${AT}', '${AT}', 'chat')`)
      database.exec(`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, metadata_json, assistant_message_id, error_message)
        VALUES ('run-1', 'chat-1', 'failed', '${AT}', '${AT}', '${AT}', '{}', 'a-1', 'interrupted by server restart')`)

      runUpTo(database, 214, 215)

      const marks = database
        .prepare("SELECT mark FROM spaces WHERE space_id IN ('a', 'b') ORDER BY space_id")
        .all()
      expect(JSON.parse(String(marks[0]?.mark))).toEqual({
        colour: "mono",
        medium: "pool",
        zoom: 1,
        aberration: 0,
        focus: 0
      })
      expect(JSON.parse(String(marks[1]?.mark)).colour).toBeNull()
      expect(
        JSON.parse(
          String(database.prepare("SELECT settings_json AS s FROM model_settings").get()?.s)
        )
      ).toEqual({
        chatModelId: "m",
        roleOverrides: {
          background: { modelId: "mem", reasoningEffort: "low" },
          helper: { modelId: "aux", reasoningEffort: null }
        }
      })
      expect(database.prepare("SELECT error_message AS e FROM chat_runs").get()?.e).toBe(
        RESTART_INTERRUPTION
      )
      const trigger = database
        .prepare("SELECT sql FROM sqlite_master WHERE name = 'trace_trim_due_run_ai'")
        .get()
      expect(String(trigger?.sql)).not.toContain("fork_of")
    } finally {
      database.close()
    }
  })
})
