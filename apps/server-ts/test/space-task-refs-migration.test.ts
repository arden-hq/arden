import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { namedPublicRef } from "../src/persistence/public-ref.js"

const AT = "2026-11-26T10:00:00.000Z"

const runUpTo = (database: DatabaseSync, from: number, maxVersion: number): void => {
  const subset = migrations.filter((migration) => migration.version <= maxVersion)
  try {
    for (const step of pendingMigrationSteps({ kind: "pending", from }, subset)) step.run(database)
  } finally {
    database.exec("PRAGMA foreign_keys = ON")
  }
}

const rows = (database: DatabaseSync, sql: string) => database.prepare(sql).all()

describe("0211 space_task_refs migration", () => {
  it("mints every Space and Task ref, converts old receipts and unsettled calls", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runUpTo(database, BASELINE_VERSION, 210)
      database.exec(`INSERT INTO spaces (space_id, name, name_key, created_at, updated_at)
        VALUES ('space-a', 'Delivery', 'delivery', '${AT}', '${AT}'),
               ('space-b', 'Delivery', 'delivery-b', '${AT}', '${AT}')`)
      database.exec(`INSERT INTO space_tasks (item_id, space_id, stable_key, text, status, owner, created_at, updated_at)
        VALUES ('item-a', 'space-a', 'notes', 'Ship notes', 'open', 'worker', '${AT}', '${AT}'),
               ('item-b', 'space-b', 'notes', 'Ship notes', 'open', 'worker', '${AT}', '${AT}')`)
      database.exec(`INSERT INTO task_proposals (proposal_id, place, space_id, dedupe_key, stable_key, text, owner,
        capture_json, sources_json, evidence_revision_key, candidate_hash, revision, seq, status, item_id,
        settlement_client_id, settlement_decision, settlement_task_json, created_at, updated_at, settled_at)
        VALUES ('prop-1', 'space', 'space-a', 'k1', 'notes', 'Ship notes', 'worker',
        '{"basis":"inferred","reason":"x"}', '[]', 'e', 'h', 1, 1, 'accepted', 'item-a', 'client', 'accept',
        '{"item_id":"item-a","text":"Ship notes","stable_key":"notes"}', '${AT}', '${AT}', '${AT}'),
        ('prop-2', 'space', 'space-a', 'k2', 'gone', 'Gone task', 'worker',
        '{"basis":"inferred","reason":"x"}', '[]', 'e2', 'h2', 1, 2, 'accepted', NULL,
        'client', 'accept', '{"item_id":"item-gone","text":"Gone task","stable_key":"gone"}', '${AT}', '${AT}', '${AT}')`)
      database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
        VALUES ('chat-1', 'chat~one', '${AT}', '${AT}', 'chat')`)
      database.exec(`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id)
        VALUES ('run-1', 'chat-1', 'pending', '${AT}', '${AT}', '{}', 'a-1')`)
      database.exec(`INSERT INTO tool_calls
        (run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state, status, started_at, ended_at)
        VALUES ('run-1', 'chat-1', 'call-1', 'task_update', '{"space_id":"space-b","key":"notes","expected_updated_at":"${AT}","patch":{"body":"x"}}', 1, 'paused', '${AT}', '${AT}'),
               ('run-1', 'chat-1', 'call-2', 'task_save_result', '{"item_id":"item-b"}', 1, 'paused', '${AT}', '${AT}')`)

      runUpTo(database, 210, 211)

      const spaces = rows(database, "SELECT space_id, space_ref FROM spaces ORDER BY space_id")
      const tasks = rows(database, "SELECT item_id, task_ref FROM space_tasks ORDER BY item_id")
      const refs = [...spaces, ...tasks].map((row) => String(row.space_ref ?? row.task_ref))
      expect(refs.every((ref) => ref !== "null" && ref !== "undefined")).toBe(true)
      expect(new Set(refs).size).toBe(refs.length)
      expect(rows(database, "SELECT 1 FROM spaces WHERE space_ref IS NULL")).toEqual([])
      expect(rows(database, "SELECT 1 FROM space_tasks WHERE task_ref IS NULL")).toEqual([])
      expect(String(spaces.find((row) => row.space_id === "space-a")?.space_ref)).toBe(
        namedPublicRef("Delivery", "space-a")
      )
      const receipts = rows(
        database,
        "SELECT proposal_id, json_extract(settlement_task_json, '$.task_ref') AS ref FROM task_proposals ORDER BY proposal_id"
      )
      expect(receipts[0]?.ref).toBe(tasks[0]?.task_ref)
      expect(receipts[1]?.ref).toBe(namedPublicRef("Gone task", "item-gone"))

      const [update] = rows(
        database,
        "SELECT arguments_json FROM tool_calls WHERE tool_call_id = 'call-1'"
      )
      expect(JSON.parse(String(update?.arguments_json))).toEqual({
        space_ref: spaces.find((row) => row.space_id === "space-b")?.space_ref,
        key: "notes",
        patch: { body: "x" }
      })
      const [save] = rows(
        database,
        "SELECT arguments_json FROM tool_calls WHERE tool_call_id = 'call-2'"
      )
      expect(JSON.parse(String(save?.arguments_json))).toEqual({ task_ref: tasks[1]?.task_ref })
    } finally {
      database.close()
    }
  })

  it("0216 rewrites pending space_archive approval payloads from space_id to space_ref", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runUpTo(database, BASELINE_VERSION, 215)
      const spaceRef = namedPublicRef("Delivery", "space-a")
      database.exec(`INSERT INTO spaces (space_id, space_ref, name, name_key, created_at, updated_at)
        VALUES ('space-a', '${spaceRef}', 'Delivery', 'delivery', '${AT}', '${AT}')`)
      database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
        VALUES ('chat-1', 'chat~one', '${AT}', '${AT}', 'chat')`)
      database.exec(`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id)
        VALUES ('run-1', 'chat-1', 'pending', '${AT}', '${AT}', '{}', 'a-1')`)
      database.exec(`INSERT INTO tool_calls
        (run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state, status, started_at, ended_at)
        VALUES ('run-1', 'chat-1', 'arch-1', 'space_archive', '{}', 1, 'paused', '${AT}', '${AT}')`)
      const payload = JSON.stringify({
        title: "Archive Space?",
        approval_data: { space_id: "space-a", space_name: "Delivery" }
      })
      database
        .prepare(
          `INSERT INTO pending_approvals
            (run_id, session_id, tool_call_id, delivery_mode, tool_name, action, scope, preview, kind, payload_json, changes_state, status, requested_at)
           VALUES ('run-1', 'chat-1', 'arch-1', 'pause', 'space_archive', 'archive', 'chat-1', 'Archive Delivery', 'tool_approval', ?, 1, 'pending', '${AT}')`
        )
        .run(payload)

      runUpTo(database, 215, 216)

      const [row] = rows(
        database,
        "SELECT payload_json FROM pending_approvals WHERE tool_call_id = 'arch-1'"
      )
      expect(JSON.parse(String(row?.payload_json))).toEqual({
        title: "Archive Space?",
        approval_data: { space_ref: spaceRef, space_name: "Delivery" }
      })
    } finally {
      database.close()
    }
  })
})
