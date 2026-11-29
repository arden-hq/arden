import type { DatabaseSync } from "node:sqlite"
import type { Migration } from "./index.js"

const FROZEN_DECISION_VISIBILITY_TABLE = `CREATE TABLE pending_decision_visibility (
    viewer_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    source_kind TEXT NOT NULL CHECK(source_kind IN ('run', 'deferred')),
    run_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    source_session_id TEXT NOT NULL REFERENCES sessions(session_id) ON DELETE CASCADE,
    route_basis TEXT NOT NULL CHECK(route_basis IN (
      'source_v1', 'agent_delegation_v1', 'side_outcome_recovery_v1', 'automation_creator_v1')),
    PRIMARY KEY (viewer_session_id, source_kind, run_id, tool_call_id),
    FOREIGN KEY (run_id, tool_call_id)
      REFERENCES pending_approvals(run_id, tool_call_id) ON DELETE CASCADE,
    CHECK(route_basis != 'side_outcome_recovery_v1' OR source_kind = 'run')
  )`

const FROZEN_DECISION_VISIBILITY_UNRESOLVED_TABLE = `CREATE TABLE pending_decision_visibility_unresolved (
    source_kind TEXT NOT NULL CHECK(source_kind IN ('run', 'deferred')),
    run_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    PRIMARY KEY (source_kind, run_id, tool_call_id),
    FOREIGN KEY (run_id, tool_call_id)
      REFERENCES pending_approvals(run_id, tool_call_id) ON DELETE CASCADE
  )`

const FROZEN_DECISION_VISIBILITY_INDEXES = [
  `CREATE INDEX idx_pending_decision_visibility_source
    ON pending_decision_visibility(source_kind, run_id, tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_approval_fk
    ON pending_decision_visibility(run_id, tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_source_session
    ON pending_decision_visibility(source_session_id)`
]

const FROZEN_DECISION_VISIBILITY_UNRESOLVED_INDEX = `CREATE INDEX idx_pending_decision_visibility_unresolved_approval_fk
    ON pending_decision_visibility_unresolved(run_id, tool_call_id)`

const FROZEN_DECISION_VISIBILITY_APPROVAL_TRIGGERS = [
  `CREATE TRIGGER pending_decision_visibility_insert
      AFTER INSERT ON pending_approvals WHEN NEW.status = 'pending'
      BEGIN SELECT RAISE(ABORT, 'Invalid decision agent lineage')
  FROM (SELECT COUNT(*) AS nodes,
    SUM(CASE WHEN session_type != 'agent' THEN 1 ELSE 0 END) AS roots,
    SUM(CASE WHEN edge_valid = 0 THEN 1 ELSE 0 END) AS invalid_edges
    FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))
  WHERE nodes = 0 OR roots = 0 OR invalid_edges > 0; INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id,
      route_basis)
    SELECT routes.viewer_session_id, CASE WHEN NEW.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END, NEW.run_id, NEW.tool_call_id,
      NEW.session_id, routes.route_basis
    FROM (SELECT lineage.session_id AS viewer_session_id,
      CASE WHEN lineage.session_id = NEW.session_id THEN 'source_v1'
        ELSE 'agent_delegation_v1' END AS route_basis
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      UNION ALL
      SELECT parent.session_id, 'side_outcome_recovery_v1'
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      JOIN session_fork_requests AS fork ON fork.child_session_id = lineage.session_id
        AND fork.state = 'ready'
        AND json_valid(fork.request_json)
        AND json_extract(fork.request_json, '$.disposition') = 'disposable'
      JOIN sessions AS parent ON parent.session_id = fork.source_session_id
        AND parent.session_type = 'chat'
      WHERE lineage.session_type = 'chat' AND NEW.delivery_mode = 'pause' AND NEW.kind = 'tool_outcome'
      UNION ALL
      SELECT creator.session_id, 'automation_creator_v1'
      FROM chat_runs AS asking
      JOIN scheduled_tasks AS automation ON automation.task_id = COALESCE(
          json_extract(asking.metadata_json, '$.run_policy.automation_id'),
          json_extract(asking.metadata_json, '$.automation.task_id'))
        AND automation.purpose = 'user_automation'
      JOIN automation_instruction_revisions AS first ON first.revision_id = (
        SELECT MIN(revision_id) FROM automation_instruction_revisions
        WHERE task_id = automation.task_id)
      JOIN chat_runs AS creating ON creating.run_id = first.source_run_id
      JOIN sessions AS creator ON creator.session_id = COALESCE(
          json_extract(creating.metadata_json, '$.run_policy.authority_session_id'),
          creating.session_id)
        AND creator.session_type = 'chat'
      WHERE asking.run_id = NEW.run_id AND NEW.kind = 'tool_approval'
        AND creator.session_id NOT IN (
          SELECT session_id FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))) AS routes
    WHERE NEW.status = 'pending'; END`,
  `CREATE TRIGGER pending_decision_visibility_update
      AFTER UPDATE OF status, session_id, kind ON pending_approvals
      BEGIN
        DELETE FROM pending_decision_visibility
          WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id;
        DELETE FROM pending_decision_visibility_unresolved
          WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id;
        SELECT RAISE(ABORT, 'Invalid decision agent lineage')
  FROM (SELECT COUNT(*) AS nodes,
    SUM(CASE WHEN session_type != 'agent' THEN 1 ELSE 0 END) AS roots,
    SUM(CASE WHEN edge_valid = 0 THEN 1 ELSE 0 END) AS invalid_edges
    FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))
  WHERE NEW.status = 'pending' AND (nodes = 0 OR roots = 0 OR invalid_edges > 0);
        INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id,
      route_basis)
    SELECT routes.viewer_session_id, CASE WHEN NEW.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END, NEW.run_id, NEW.tool_call_id,
      NEW.session_id, routes.route_basis
    FROM (SELECT lineage.session_id AS viewer_session_id,
      CASE WHEN lineage.session_id = NEW.session_id THEN 'source_v1'
        ELSE 'agent_delegation_v1' END AS route_basis
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      UNION ALL
      SELECT parent.session_id, 'side_outcome_recovery_v1'
      FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id) AS lineage
      JOIN session_fork_requests AS fork ON fork.child_session_id = lineage.session_id
        AND fork.state = 'ready'
        AND json_valid(fork.request_json)
        AND json_extract(fork.request_json, '$.disposition') = 'disposable'
      JOIN sessions AS parent ON parent.session_id = fork.source_session_id
        AND parent.session_type = 'chat'
      WHERE lineage.session_type = 'chat' AND NEW.delivery_mode = 'pause' AND NEW.kind = 'tool_outcome'
      UNION ALL
      SELECT creator.session_id, 'automation_creator_v1'
      FROM chat_runs AS asking
      JOIN scheduled_tasks AS automation ON automation.task_id = COALESCE(
          json_extract(asking.metadata_json, '$.run_policy.automation_id'),
          json_extract(asking.metadata_json, '$.automation.task_id'))
        AND automation.purpose = 'user_automation'
      JOIN automation_instruction_revisions AS first ON first.revision_id = (
        SELECT MIN(revision_id) FROM automation_instruction_revisions
        WHERE task_id = automation.task_id)
      JOIN chat_runs AS creating ON creating.run_id = first.source_run_id
      JOIN sessions AS creator ON creator.session_id = COALESCE(
          json_extract(creating.metadata_json, '$.run_policy.authority_session_id'),
          creating.session_id)
        AND creator.session_type = 'chat'
      WHERE asking.run_id = NEW.run_id AND NEW.kind = 'tool_approval'
        AND creator.session_id NOT IN (
          SELECT session_id FROM (
  WITH RECURSIVE lineage(session_id) AS (
      SELECT start.session_id FROM (SELECT session_id FROM sessions WHERE session_id = NEW.session_id) AS start
      UNION
      SELECT parent.session_id FROM lineage AS walk
      JOIN sessions AS child ON child.session_id = walk.session_id
      JOIN sessions AS parent ON parent.session_id = child.parent_session_id
      WHERE (child.session_type = 'agent')
    )
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id))) AS routes
    WHERE NEW.status = 'pending';
      END`,
  `CREATE TRIGGER pending_decision_visibility_immutable_identity
      BEFORE UPDATE OF run_id, tool_call_id, delivery_mode ON pending_approvals
      WHEN OLD.run_id IS NOT NEW.run_id OR OLD.tool_call_id IS NOT NEW.tool_call_id
        OR OLD.delivery_mode IS NOT NEW.delivery_mode
      BEGIN SELECT RAISE(ABORT, 'Decision source identity is immutable'); END`
]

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

  database.exec(FROZEN_DECISION_VISIBILITY_TABLE)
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

  database.exec(FROZEN_DECISION_VISIBILITY_UNRESOLVED_TABLE)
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
  for (const statement of FROZEN_DECISION_VISIBILITY_INDEXES) database.exec(statement)
  database.exec(FROZEN_DECISION_VISIBILITY_UNRESOLVED_INDEX)
  for (const statement of FROZEN_DECISION_VISIBILITY_APPROVAL_TRIGGERS) database.exec(statement)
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
