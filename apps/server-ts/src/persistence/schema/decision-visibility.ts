import { sessionAncestorsText } from "../sqlite/tree-walk.js"
import { disposableForkSql } from "./fork-disposition.js"

export { decisionRecipientTriggers } from "./decision-visibility-released.js"

export const decisionLineageSql = (sourceId: "NEW.session_id" | "?"): string => `
  WITH RECURSIVE ${sessionAncestorsText({
    name: "lineage",
    from: `SELECT session_id FROM sessions WHERE session_id = ${sourceId}`,
    where: "child.session_type = 'agent'"
  })}
  SELECT node.session_id, node.session_type,
    CASE WHEN node.session_type != 'agent' OR EXISTS (
      SELECT 1 FROM sessions AS parent
      JOIN chat_runs AS parent_run ON parent_run.run_id = node.parent_run_id
        AND parent_run.session_id = parent.session_id
      WHERE parent.session_id = node.parent_session_id
    ) THEN 1 ELSE 0 END AS edge_valid
  FROM lineage JOIN sessions AS node ON node.session_id = lineage.session_id`

const sourceKindSql = "CASE WHEN NEW.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END"

const creatorRoute = `UNION ALL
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
          SELECT session_id FROM (${decisionLineageSql("NEW.session_id")}))`

const sideOutcome = `UNION ALL
      SELECT parent.session_id, 'side_outcome_recovery_v1'
      FROM (${decisionLineageSql("NEW.session_id")}) AS lineage
      JOIN session_fork_requests AS fork ON fork.child_session_id = lineage.session_id
        AND fork.state = 'ready'
        AND json_valid(fork.request_json)
        AND ${disposableForkSql("fork")}
      JOIN sessions AS parent ON parent.session_id = fork.source_session_id
        AND parent.session_type = 'chat'
      WHERE lineage.session_type = 'chat' AND NEW.delivery_mode = 'pause' AND NEW.kind = 'tool_outcome'`

const insertRecipients = `INSERT INTO pending_decision_visibility (
      viewer_session_id, source_kind, run_id, tool_call_id, source_session_id,
      route_basis)
    SELECT routes.viewer_session_id, ${sourceKindSql}, NEW.run_id, NEW.tool_call_id,
      NEW.session_id, routes.route_basis
    FROM (SELECT lineage.session_id AS viewer_session_id,
      CASE WHEN lineage.session_id = NEW.session_id THEN 'source_v1'
        ELSE 'agent_delegation_v1' END AS route_basis
      FROM (${decisionLineageSql("NEW.session_id")}) AS lineage
      ${sideOutcome}
      ${creatorRoute}) AS routes
    WHERE NEW.status = 'pending'`

const validateLineage = `SELECT RAISE(ABORT, 'Invalid decision agent lineage')
  FROM (SELECT COUNT(*) AS nodes,
    SUM(CASE WHEN session_type != 'agent' THEN 1 ELSE 0 END) AS roots,
    SUM(CASE WHEN edge_valid = 0 THEN 1 ELSE 0 END) AS invalid_edges
    FROM (${decisionLineageSql("NEW.session_id")}))
  WHERE nodes = 0 OR roots = 0 OR invalid_edges > 0`

export const PENDING_DECISION_VISIBILITY_TABLE = `CREATE TABLE pending_decision_visibility (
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

export const PENDING_DECISION_VISIBILITY_INDEXES = [
  `CREATE INDEX idx_pending_decision_visibility_source
    ON pending_decision_visibility(source_kind, run_id, tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_approval_fk
    ON pending_decision_visibility(run_id, tool_call_id)`,
  `CREATE INDEX idx_pending_decision_visibility_source_session
    ON pending_decision_visibility(source_session_id)`
] as const

export const PENDING_DECISION_VISIBILITY_UNRESOLVED_TABLE = `CREATE TABLE pending_decision_visibility_unresolved (
    source_kind TEXT NOT NULL CHECK(source_kind IN ('run', 'deferred')),
    run_id TEXT NOT NULL,
    tool_call_id TEXT NOT NULL,
    PRIMARY KEY (source_kind, run_id, tool_call_id),
    FOREIGN KEY (run_id, tool_call_id)
      REFERENCES pending_approvals(run_id, tool_call_id) ON DELETE CASCADE
  )`

export const PENDING_DECISION_VISIBILITY_UNRESOLVED_INDEX = `CREATE INDEX idx_pending_decision_visibility_unresolved_approval_fk
    ON pending_decision_visibility_unresolved(run_id, tool_call_id)`

export const PENDING_DECISION_VISIBILITY_APPROVAL_TRIGGERS = [
  `CREATE TRIGGER pending_decision_visibility_insert
      AFTER INSERT ON pending_approvals WHEN NEW.status = 'pending'
      BEGIN ${validateLineage}; ${insertRecipients}; END`,
  `CREATE TRIGGER pending_decision_visibility_update
      AFTER UPDATE OF status, session_id, kind ON pending_approvals
      BEGIN
        DELETE FROM pending_decision_visibility
          WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id;
        DELETE FROM pending_decision_visibility_unresolved
          WHERE run_id = OLD.run_id AND tool_call_id = OLD.tool_call_id;
        ${validateLineage.replace("WHERE nodes = 0 OR roots = 0 OR invalid_edges > 0", "WHERE NEW.status = 'pending' AND (nodes = 0 OR roots = 0 OR invalid_edges > 0)")};
        ${insertRecipients};
      END`,
  `CREATE TRIGGER pending_decision_visibility_immutable_identity
      BEFORE UPDATE OF run_id, tool_call_id, delivery_mode ON pending_approvals
      WHEN OLD.run_id IS NOT NEW.run_id OR OLD.tool_call_id IS NOT NEW.tool_call_id
        OR OLD.delivery_mode IS NOT NEW.delivery_mode
      BEGIN SELECT RAISE(ABORT, 'Decision source identity is immutable'); END`
] as const

export const decisionVisibilityStatements = [
  `CREATE INDEX idx_pending_approvals_pending_backfill
    ON pending_approvals(status) WHERE status = 'pending'`,
  PENDING_DECISION_VISIBILITY_TABLE,
  ...PENDING_DECISION_VISIBILITY_INDEXES,
  PENDING_DECISION_VISIBILITY_UNRESOLVED_TABLE,
  PENDING_DECISION_VISIBILITY_UNRESOLVED_INDEX,
  `CREATE TRIGGER pending_decision_visibility_immutable_agent_edge
    BEFORE UPDATE OF session_type, parent_session_id, parent_run_id,
      parent_tool_call_id ON sessions
    WHEN OLD.session_type IS NOT NEW.session_type OR
      (OLD.session_type = 'agent' AND (
        OLD.parent_session_id IS NOT NEW.parent_session_id OR
        OLD.parent_run_id IS NOT NEW.parent_run_id OR
        OLD.parent_tool_call_id IS NOT NEW.parent_tool_call_id))
    BEGIN SELECT RAISE(ABORT, 'Agent delegation is immutable'); END`,
  ...PENDING_DECISION_VISIBILITY_APPROVAL_TRIGGERS
] as const
