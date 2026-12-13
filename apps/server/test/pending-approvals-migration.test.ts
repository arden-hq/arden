import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import {
  BASELINE_VERSION,
  LATEST_SCHEMA_VERSION,
  migrations
} from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { captureStatements } from "../src/persistence/sqlite/tells/capture.js"

const AT = "2026-11-26T10:00:00.000Z"
const RESOLVED = "2026-11-26T10:01:00.000Z"

const runUpTo = (database: DatabaseSync, from: number, maxVersion: number): void => {
  const subset = migrations.filter((migration) => migration.version <= maxVersion)
  try {
    for (const step of pendingMigrationSteps({ kind: "pending", from }, subset)) {
      step.run(database)
    }
  } finally {
    database.exec("PRAGMA foreign_keys = ON")
  }
}

describe("0205 pending_approvals migration", () => {
  it("migrates tool_approvals, deferred_tool_calls, and visibility routes preserving rows, triggers, and tell captures", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runUpTo(database, BASELINE_VERSION, 204)

      database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type)
        VALUES ('chat-main', 'chat~main', '${AT}', '${AT}', 'chat'),
               ('chat-side', 'chat~side', '${AT}', '${AT}', 'chat')`)
      database.exec(`INSERT INTO sessions
        (session_id, public_ref, started_at, last_activity, session_type,
         parent_session_id, parent_run_id, parent_tool_call_id)
        VALUES ('agent-orphan', 'agent~orphan', '${AT}', '${AT}', 'agent',
                'chat-main', 'missing-parent-run', 'spawn-orphan')`)
      database.exec(`INSERT INTO session_fork_requests
        (request_id, source_session_id, request_json, child_session_id, state)
        VALUES ('fork-1', 'chat-main', '{"disposition":"disposable"}', 'chat-side', 'ready')`)
      database.exec(`INSERT INTO space_tasks
        (item_id, stable_key, text, status, owner, created_at, updated_at)
        VALUES ('task-1', 'task-1', 'Task 1', 'open', 'worker', '${AT}', '${AT}')`)
      database.exec(`INSERT INTO chat_runs
        (run_id, session_id, status, started_at, updated_at, metadata_json, assistant_message_id)
        VALUES ('run-main', 'chat-main', 'pending', '${AT}', '${AT}',
                '{"run_context":{"task":{"item_id":"task-1","generation":0}}}', 'a-main'),
               ('run-side', 'chat-side', 'pending', '${AT}', '${AT}', '{}', 'a-side'),
               ('run-agent', 'agent-child', 'pending', '${AT}', '${AT}', '{}', 'a-agent'),
               ('run-orphan', 'agent-orphan', 'pending', '${AT}', '${AT}', '{}', 'a-orphan')`)
      database.exec(`INSERT INTO sessions
        (session_id, public_ref, started_at, last_activity, session_type,
         parent_session_id, parent_run_id, parent_tool_call_id)
        VALUES ('agent-child', 'agent~child', '${AT}', '${AT}', 'agent',
                'chat-main', 'run-main', 'spawn-1')`)

      database.exec(`INSERT INTO tool_calls
        (run_id, session_id, tool_call_id, tool_name, arguments_json, changes_state, status, started_at, ended_at)
        VALUES ('run-main', 'chat-main', 'pause-pending', 'file_write', '{"path":"/tmp/a"}', 1, 'paused', '${AT}', '${AT}'),
               ('run-main', 'chat-main', 'pause-approved', 'file_write', '{"path":"/tmp/b"}', 1, 'ready', '${AT}', NULL),
               ('run-side', 'chat-side', 'outcome-pending', 'file_write', '{"path":"/tmp/c"}', 1, 'paused', '${AT}', '${AT}'),
               ('run-agent', 'agent-child', 'agent-pending', 'file_write', '{"path":"/tmp/d"}', 1, 'paused', '${AT}', '${AT}'),
               ('run-main', 'chat-main', 'def-pending', 'email_send', '{"subject":"Hi"}', 1, 'paused', '${AT}', '${AT}'),
               ('run-main', 'chat-main', 'def-approved', 'email_send', '{"subject":"Go"}', 1, 'paused', '${AT}', '${AT}'),
               ('run-main', 'chat-main', 'def-ran', 'email_send', '{"subject":"Done"}', 1, 'paused', '${AT}', '${AT}'),
               ('run-orphan', 'agent-orphan', 'orphan-call', 'file_write', '{}', 1, 'paused', '${AT}', '${AT}')`)

      database.exec(`INSERT INTO tool_approvals
        (run_id, session_id, tool_call_id, tool_name, action, scope, preview, status, requested_at, resolved_at, kind, payload_json, resolution_json)
        VALUES ('run-main', 'chat-main', 'pause-pending', 'file_write', 'approval', 'state_change', 'Write a', 'pending', '${AT}', NULL, 'tool_approval', '{"description":"Write a"}', NULL),
               ('run-main', 'chat-main', 'pause-approved', 'file_write', 'approval', 'state_change', 'Write b', 'approved', '${AT}', '${RESOLVED}', 'tool_approval', '{}', '{"approved":true,"feedback":null}'),
               ('run-side', 'chat-side', 'outcome-pending', 'file_write', 'verify_outcome', 'state_change', 'Check c', 'pending', '${AT}', NULL, 'tool_outcome', '{}', NULL),
               ('run-agent', 'agent-child', 'agent-pending', 'file_write', 'approval', 'state_change', 'Agent d', 'pending', '${AT}', NULL, 'tool_approval', '{}', NULL)`)

      database.exec(`INSERT INTO deferred_tool_calls
        (run_id, session_id, tool_call_id, tool_name, action, scope, preview, payload_json, arguments_json, changes_state, status, requested_at, resolved_at, result_json)
        VALUES ('run-main', 'chat-main', 'def-pending', 'email_send', 'approval', 'state_change', 'Send hi', '{"description":"Send hi"}', '{"subject":"Hi"}', 1, 'pending', '${AT}', NULL, NULL),
               ('run-main', 'chat-main', 'def-approved', 'email_send', 'approval', 'state_change', 'Send go', '{}', '{"subject":"Go"}', 1, 'approved', '${AT}', '${RESOLVED}', NULL),
               ('run-main', 'chat-main', 'def-ran', 'email_send', 'approval', 'state_change', 'Send done', '{}', '{"subject":"Done"}', 1, 'ran', '${AT}', '${RESOLVED}', '{"content":"Sent","preview":"Sent"}')`)

      database.exec("DROP TRIGGER pending_decision_visibility_run_insert")
      database.exec(`INSERT INTO tool_approvals
        (run_id, session_id, tool_call_id, tool_name, action, scope, status, requested_at)
        VALUES ('run-orphan', 'agent-orphan', 'orphan-call', 'file_write', 'approval', 'state_change', 'pending', '${AT}')`)
      database.exec(`INSERT INTO pending_decision_visibility_unresolved
        (source_kind, run_id, tool_call_id, approval_run_id, approval_tool_call_id, deferred_run_id, deferred_tool_call_id)
        VALUES ('run', 'run-orphan', 'orphan-call', 'run-orphan', 'orphan-call', NULL, NULL)`)

      const visibilityBefore = database
        .prepare(
          `SELECT viewer_session_id, source_kind, run_id, tool_call_id, source_session_id, route_basis
           FROM pending_decision_visibility
           ORDER BY viewer_session_id, source_kind, run_id, tool_call_id`
        )
        .all()

      runUpTo(database, 204, 205)

      expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([])
      expect(
        database
          .prepare(
            "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('tool_approvals', 'deferred_tool_calls', 'pending_approvals') ORDER BY name"
          )
          .all()
      ).toEqual([{ name: "pending_approvals" }])

      const visibilityColumns = database
        .prepare("SELECT name FROM pragma_table_info('pending_decision_visibility') ORDER BY cid")
        .all()
        .map((row) => String(row.name))
      expect(visibilityColumns).toEqual([
        "viewer_session_id",
        "source_kind",
        "run_id",
        "tool_call_id",
        "source_session_id",
        "route_basis"
      ])

      const migratedRows = database
        .prepare(
          `SELECT run_id, tool_call_id, delivery_mode, status, kind, arguments_json, changes_state, resolution_json, result_json
           FROM pending_approvals
           ORDER BY run_id, tool_call_id`
        )
        .all()
      expect(migratedRows).toEqual([
        {
          run_id: "run-agent",
          tool_call_id: "agent-pending",
          delivery_mode: "pause",
          status: "pending",
          kind: "tool_approval",
          arguments_json: null,
          changes_state: null,
          resolution_json: null,
          result_json: null
        },
        {
          run_id: "run-main",
          tool_call_id: "def-approved",
          delivery_mode: "deferred",
          status: "approved",
          kind: "tool_approval",
          arguments_json: '{"subject":"Go"}',
          changes_state: 1,
          resolution_json: null,
          result_json: null
        },
        {
          run_id: "run-main",
          tool_call_id: "def-pending",
          delivery_mode: "deferred",
          status: "pending",
          kind: "tool_approval",
          arguments_json: '{"subject":"Hi"}',
          changes_state: 1,
          resolution_json: null,
          result_json: null
        },
        {
          run_id: "run-main",
          tool_call_id: "def-ran",
          delivery_mode: "deferred",
          status: "ran",
          kind: "tool_approval",
          arguments_json: '{"subject":"Done"}',
          changes_state: 1,
          resolution_json: null,
          result_json: '{"content":"Sent","preview":"Sent"}'
        },
        {
          run_id: "run-main",
          tool_call_id: "pause-approved",
          delivery_mode: "pause",
          status: "approved",
          kind: "tool_approval",
          arguments_json: null,
          changes_state: null,
          resolution_json: '{"approved":true,"feedback":null}',
          result_json: null
        },
        {
          run_id: "run-main",
          tool_call_id: "pause-pending",
          delivery_mode: "pause",
          status: "pending",
          kind: "tool_approval",
          arguments_json: null,
          changes_state: null,
          resolution_json: null,
          result_json: null
        },
        {
          run_id: "run-orphan",
          tool_call_id: "orphan-call",
          delivery_mode: "pause",
          status: "pending",
          kind: "tool_approval",
          arguments_json: null,
          changes_state: null,
          resolution_json: null,
          result_json: null
        },
        {
          run_id: "run-side",
          tool_call_id: "outcome-pending",
          delivery_mode: "pause",
          status: "pending",
          kind: "tool_outcome",
          arguments_json: null,
          changes_state: null,
          resolution_json: null,
          result_json: null
        }
      ])

      const visibilityAfter = database
        .prepare(
          `SELECT viewer_session_id, source_kind, run_id, tool_call_id, source_session_id, route_basis
           FROM pending_decision_visibility
           ORDER BY viewer_session_id, source_kind, run_id, tool_call_id`
        )
        .all()
      expect(visibilityAfter).toEqual(visibilityBefore)
      expect(
        database
          .prepare(
            "SELECT source_kind, run_id, tool_call_id FROM pending_decision_visibility_unresolved"
          )
          .all()
      ).toEqual([{ source_kind: "run", run_id: "run-orphan", tool_call_id: "orphan-call" }])

      runUpTo(database, 205, LATEST_SCHEMA_VERSION)
      for (const statement of captureStatements) database.exec(statement)

      database.exec(`UPDATE space_tasks SET status = 'cancelled', updated_at = '${RESOLVED}'
        WHERE item_id = 'task-1'`)
      expect(
        database
          .prepare(
            "SELECT tool_call_id, delivery_mode, status FROM pending_approvals WHERE run_id = 'run-main' AND tool_call_id IN ('pause-pending', 'def-pending') ORDER BY tool_call_id"
          )
          .all()
      ).toEqual([
        { tool_call_id: "def-pending", delivery_mode: "deferred", status: "rejected" },
        { tool_call_id: "pause-pending", delivery_mode: "pause", status: "pending" }
      ])
      expect(
        database
          .prepare(
            "SELECT 1 FROM pending_decision_visibility WHERE run_id = 'run-main' AND tool_call_id = 'def-pending'"
          )
          .all()
      ).toEqual([])

      database.exec(`UPDATE pending_approvals
        SET status = 'approved', resolved_at = '${RESOLVED}', resolution_json = '{"approved":true,"feedback":null}'
        WHERE run_id = 'run-main' AND tool_call_id = 'pause-pending'`)
      expect(
        database
          .prepare(
            "SELECT 1 FROM pending_decision_visibility WHERE run_id = 'run-main' AND tool_call_id = 'pause-pending'"
          )
          .all()
      ).toEqual([])
      expect(
        database
          .prepare(
            "SELECT tool_call_id, kind, status FROM tool_approval_decisions WHERE run_id = 'run-main' ORDER BY decision_id"
          )
          .all()
      ).toEqual([
        { tool_call_id: "def-pending", kind: "resolved", status: "rejected" },
        { tool_call_id: "pause-pending", kind: "resolved", status: "approved" }
      ])
    } finally {
      database.close()
    }
  })
})
