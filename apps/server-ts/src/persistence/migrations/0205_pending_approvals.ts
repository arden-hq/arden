import type { DatabaseSync } from "node:sqlite"
import {
  PENDING_DECISION_VISIBILITY_APPROVAL_TRIGGERS,
  PENDING_DECISION_VISIBILITY_INDEXES,
  PENDING_DECISION_VISIBILITY_TABLE,
  PENDING_DECISION_VISIBILITY_UNRESOLVED_INDEX,
  PENDING_DECISION_VISIBILITY_UNRESOLVED_TABLE
} from "../schema/decision-visibility.js"
import type { Migration } from "./index.js"

export const PENDING_APPROVALS_TABLE = `CREATE TABLE pending_approvals (
      run_id TEXT NOT NULL CHECK(length(run_id) > 0),
      session_id TEXT NOT NULL CHECK(length(session_id) > 0),
      tool_call_id TEXT NOT NULL CHECK(length(tool_call_id) > 0),
      delivery_mode TEXT NOT NULL CHECK(delivery_mode IN ('pause', 'deferred')),
      tool_name TEXT NOT NULL CHECK(length(tool_name) > 0),
      action TEXT NOT NULL CHECK(length(action) > 0),
      scope TEXT NOT NULL CHECK(length(scope) > 0),
      preview TEXT,
      diff TEXT,
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'ran')),
      requested_at TEXT NOT NULL,
      resolved_at TEXT,
      expires_at TEXT,
      result_feedback TEXT,
      kind TEXT NOT NULL DEFAULT 'tool_approval' CHECK(kind IN ('tool_approval', 'tool_outcome')),
      payload_json TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(payload_json) AND json_type(payload_json) = 'object'),
      resolution_json TEXT CHECK(resolution_json IS NULL OR (json_valid(resolution_json) AND json_type(resolution_json) = 'object')),
      arguments_json TEXT CHECK(arguments_json IS NULL OR (json_valid(arguments_json) AND json_type(arguments_json) = 'object')),
      changes_state INTEGER CHECK(changes_state IS NULL OR changes_state IN (0, 1)),
      result_json TEXT CHECK(result_json IS NULL OR (json_valid(result_json) AND json_type(result_json) = 'object')),
      PRIMARY KEY (run_id, tool_call_id),
      FOREIGN KEY (run_id, session_id, tool_call_id)
        REFERENCES tool_calls(run_id, session_id, tool_call_id) ON DELETE CASCADE,
      CHECK(expires_at IS NULL OR expires_at >= requested_at),
      CHECK(delivery_mode = 'deferred' OR (status IN ('pending', 'approved', 'rejected') AND result_json IS NULL)),
      CHECK(delivery_mode = 'pause' OR (kind = 'tool_approval' AND arguments_json IS NOT NULL AND changes_state IS NOT NULL)),
      CHECK((status = 'pending') = (resolved_at IS NULL)),
      CHECK(delivery_mode = 'deferred' OR (status = 'pending') = (resolution_json IS NULL)),
      CHECK((status = 'ran') = (result_json IS NOT NULL))
    )`

export const PENDING_APPROVALS_INDEXES = [
  "CREATE INDEX idx_pending_approvals_run ON pending_approvals(run_id)",
  "CREATE INDEX idx_pending_approvals_session_status ON pending_approvals(session_id, status)",
  "CREATE INDEX idx_pending_approvals_mode_status ON pending_approvals(delivery_mode, status, session_id)"
] as const

export const PENDING_APPROVAL_DECISION_TRIGGERS = [
  `CREATE TRIGGER tool_approval_decision_recorded AFTER UPDATE OF status ON pending_approvals
      WHEN OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected') AND NEW.kind = 'tool_approval' BEGIN
      INSERT INTO tool_approval_decisions
        (run_id, tool_call_id, session_id, tool_name, kind, status, requested_at, resolved_at, recorded_at)
      VALUES (NEW.run_id, NEW.tool_call_id, NEW.session_id, NEW.tool_name, 'resolved',
        NEW.status, NEW.requested_at, NEW.resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END`,
  `CREATE TRIGGER tool_approval_decision_before_reuse BEFORE UPDATE OF status ON pending_approvals
      WHEN OLD.status IN ('approved', 'rejected') AND NEW.status = 'pending' AND OLD.kind = 'tool_approval' BEGIN
      INSERT INTO tool_approval_decisions
        (run_id, tool_call_id, session_id, tool_name, kind, status, requested_at, resolved_at, recorded_at)
      SELECT OLD.run_id, OLD.tool_call_id, OLD.session_id, OLD.tool_name, 'baseline',
        OLD.status, OLD.requested_at, OLD.resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE NOT EXISTS (SELECT 1 FROM tool_approval_decisions
        WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id);
    END`,
  `CREATE TRIGGER tool_approval_decision_before_delete BEFORE DELETE ON pending_approvals
      WHEN OLD.status IN ('approved', 'rejected') AND OLD.kind = 'tool_approval' BEGIN
      INSERT INTO tool_approval_decisions
        (run_id, tool_call_id, session_id, tool_name, kind, status, requested_at, resolved_at, recorded_at)
      SELECT OLD.run_id, OLD.tool_call_id, OLD.session_id, OLD.tool_name, 'baseline',
        OLD.status, OLD.requested_at, OLD.resolved_at, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
      WHERE NOT EXISTS (SELECT 1 FROM tool_approval_decisions
        WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id);
    END`
] as const

export const TASK_REVOKE_ATTEMPTS_TRIGGER = `CREATE TRIGGER task_revoke_attempts AFTER UPDATE OF status, owner ON space_tasks
      WHEN (NEW.status <> OLD.status AND NEW.status <> 'open')
        OR NEW.owner <> OLD.owner
      BEGIN
        UPDATE space_tasks SET generation = OLD.generation + 1 WHERE item_id = NEW.item_id;
        UPDATE run_questions SET closed_at = NEW.updated_at
          WHERE resolution IS NULL AND closed_at IS NULL
            AND (NEW.status IN ('done', 'cancelled') OR NEW.owner <> OLD.owner)
            AND run_id IN (SELECT run_id FROM chat_runs
              WHERE json_extract(metadata_json, '$.run_context.task.item_id') = NEW.item_id);
        UPDATE pending_approvals SET status = 'rejected', resolved_at = NEW.updated_at
          WHERE delivery_mode = 'deferred' AND status = 'pending'
            AND (NEW.status IN ('done', 'cancelled') OR NEW.owner <> OLD.owner)
            AND run_id IN (SELECT run_id FROM chat_runs
              WHERE json_extract(metadata_json, '$.run_context.task.item_id') = NEW.item_id);
        UPDATE automation_deliveries SET status = 'discarded',
          payload = json_set(payload, '$.withdrawal', json_object('at', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 'reason', 'task_changed'))
          WHERE status = 'pending' AND json_extract(payload, '$.kind') = 'answer'
            AND json_extract(payload, '$.context.task.item_id') = NEW.item_id;
      END`

const up = (database: DatabaseSync): void => {
  database.exec(PENDING_APPROVALS_TABLE)
  database.exec(`INSERT INTO pending_approvals (
      run_id, session_id, tool_call_id, delivery_mode, tool_name, action, scope,
      preview, diff, status, requested_at, resolved_at, expires_at,
      result_feedback, kind, payload_json, resolution_json
    )
    SELECT run_id, session_id, tool_call_id, 'pause', tool_name, action, scope,
      preview, diff, status, requested_at, resolved_at, expires_at,
      result_feedback, kind, payload_json, resolution_json
    FROM tool_approvals`)
  database.exec(`INSERT INTO pending_approvals (
      run_id, session_id, tool_call_id, delivery_mode, tool_name, action, scope,
      preview, diff, status, requested_at, resolved_at, kind,
      payload_json, arguments_json, changes_state, result_json
    )
    SELECT run_id, session_id, tool_call_id, 'deferred', tool_name, action, scope,
      preview, diff, status, requested_at, resolved_at, 'tool_approval',
      payload_json, arguments_json, changes_state, result_json
    FROM deferred_tool_calls
    WHERE NOT EXISTS (
      SELECT 1 FROM pending_approvals AS existing
      WHERE existing.run_id = deferred_tool_calls.run_id
        AND existing.tool_call_id = deferred_tool_calls.tool_call_id
    )`)

  database.exec("PRAGMA legacy_alter_table = ON")
  try {
    database.exec(
      "ALTER TABLE pending_decision_visibility RENAME TO pending_decision_visibility_prior"
    )
    database.exec(
      "ALTER TABLE pending_decision_visibility_unresolved RENAME TO pending_decision_visibility_unresolved_prior"
    )
  } finally {
    database.exec("PRAGMA legacy_alter_table = OFF")
  }

  database.exec(PENDING_DECISION_VISIBILITY_TABLE)
  database.exec(`INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id, route_basis
    )
    SELECT prior.viewer_session_id, prior.source_kind, prior.run_id, prior.tool_call_id,
      prior.source_session_id, prior.route_basis
    FROM pending_decision_visibility_prior AS prior
    JOIN pending_approvals AS approval
      ON approval.run_id = prior.run_id AND approval.tool_call_id = prior.tool_call_id
    WHERE (prior.source_kind = 'run' AND approval.delivery_mode = 'pause')
      OR (prior.source_kind = 'deferred' AND approval.delivery_mode = 'deferred')`)
  database.exec("DROP TABLE pending_decision_visibility_prior")

  database.exec(PENDING_DECISION_VISIBILITY_UNRESOLVED_TABLE)
  database.exec(`INSERT INTO pending_decision_visibility_unresolved (
      source_kind, run_id, tool_call_id
    )
    SELECT prior.source_kind, prior.run_id, prior.tool_call_id
    FROM pending_decision_visibility_unresolved_prior AS prior
    JOIN pending_approvals AS approval
      ON approval.run_id = prior.run_id AND approval.tool_call_id = prior.tool_call_id
    WHERE (prior.source_kind = 'run' AND approval.delivery_mode = 'pause')
      OR (prior.source_kind = 'deferred' AND approval.delivery_mode = 'deferred')`)
  database.exec("DROP TABLE pending_decision_visibility_unresolved_prior")

  database.exec("DROP TABLE tool_approvals")
  database.exec("DROP TABLE deferred_tool_calls")

  for (const statement of PENDING_APPROVALS_INDEXES) database.exec(statement)
  database.exec(`CREATE INDEX idx_pending_approvals_pending_backfill
    ON pending_approvals(status) WHERE status = 'pending'`)
  for (const statement of PENDING_DECISION_VISIBILITY_INDEXES) database.exec(statement)
  database.exec(PENDING_DECISION_VISIBILITY_UNRESOLVED_INDEX)
  for (const statement of PENDING_DECISION_VISIBILITY_APPROVAL_TRIGGERS) database.exec(statement)
  for (const statement of PENDING_APPROVAL_DECISION_TRIGGERS) database.exec(statement)

  database.exec("DROP TRIGGER task_revoke_attempts")
  database.exec(TASK_REVOKE_ATTEMPTS_TRIGGER)
}

export const pendingApprovals: Migration = {
  version: 205,
  name: "pending_approvals",
  foreignKeys: {
    kind: "rebuilds",
    tables: [
      "pending_approvals",
      "pending_decision_visibility",
      "pending_decision_visibility_unresolved"
    ]
  },
  up
}
