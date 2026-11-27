import type { SqlClient, Statement } from "effect/unstable/sql"
import { DateTime, Effect } from "effect"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { deleteStreamInTransaction } from "@arden-hq/journal/effect"

import type { SessionLifecycleEvents } from "../sessions/events.js"
import { SESSION_OWNED_TABLES, SESSION_RUN_TABLE } from "../sessions/ownership.js"
import { deleteRunSidecarsBySessionInTransaction } from "./run-authority.js"
import { disposableForkSql } from "../schema/fork-disposition.js"
import { haltAutomation } from "./automation-authority.js"
import { sessionActiveWorkSql } from "./work-retention.js"
import { sessionDescendants } from "./tree-walk.js"
import { taskJobId } from "../space-job-id.js"
import { uploadIdsIn } from "../sessions/chat-uploads.js"

const deleteSessionOwnedData = Effect.fn("SqliteSession.deleteOwnedData")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"],
  sessionId: string
) {
  const now = DateTime.formatIso(yield* DateTime.now)
  yield* sql`INSERT INTO session_file_cleanup (session_id, queued_at)
    VALUES (${sessionId}, ${now})
    ON CONFLICT(session_id) DO NOTHING`
  const attaching = yield* sql<{ readonly message_json: string }>`SELECT message_json
    FROM session_messages
    WHERE session_id = ${sessionId} AND role IN (${ROLE.user}, ${ROLE.interaction})
      AND instr(message_json, '/uploads/') > 0`
  for (const uploadId of uploadIdsIn(attaching.map((row) => row.message_json).join("\n"))) {
    yield* sql`INSERT INTO chat_upload_cleanup (upload_id, queued_at)
      VALUES (${uploadId}, ${now})
      ON CONFLICT(upload_id) DO NOTHING`
  }
  yield* deleteRunSidecarsBySessionInTransaction(sql, sessionId)
  const endedTasks = yield* sql<{ readonly item_id: string }>`SELECT item_id FROM space_tasks
    WHERE home_session_id = ${sessionId} AND space_id IS NULL`
  for (const task of endedTasks)
    yield* haltAutomation({
      sql,
      sessionEvents,
      automationId: taskJobId(task.item_id),
      halt: "stop"
    })
  yield* sql`DELETE FROM space_tasks WHERE home_session_id = ${sessionId} AND space_id IS NULL`
  yield* sql`UPDATE space_tasks SET home_session_id = NULL, runs_in = 'background'
    WHERE home_session_id = ${sessionId}`
  for (const table of SESSION_OWNED_TABLES) {
    if (table === SESSION_RUN_TABLE) {
      yield* sql`DELETE FROM chat_runs WHERE session_id = ${sessionId}
        AND NOT EXISTS (SELECT 1 FROM run_questions WHERE run_questions.run_id = chat_runs.run_id)
        AND NOT EXISTS (SELECT 1 FROM automation_runs WHERE automation_runs.chat_run_id = chat_runs.run_id)
        AND NOT EXISTS (SELECT 1 FROM sessions AS spawned WHERE spawned.parent_run_id = chat_runs.run_id)
        AND NOT EXISTS (SELECT 1 FROM automation_delivery_runs AS named WHERE named.run_id = chat_runs.run_id)`
    } else {
      yield* sql.unsafe(`DELETE FROM "${table}" WHERE session_id = ?`, [sessionId])
    }
  }
  yield* sql`UPDATE permission_rules
    SET source_question_id = NULL, source_run_id = NULL, source_tool_call_id = NULL
    WHERE rule_id IN (SELECT permission_id FROM permission_changes
      WHERE permission_kind = 'rule' AND source_session_id = ${sessionId})`
  yield* sql`DELETE FROM question_decisions WHERE session_id = ${sessionId}`
  yield* sql`DELETE FROM tool_approval_decisions WHERE session_id = ${sessionId}`
  yield* sql`DELETE FROM permission_changes
    WHERE source_session_id = ${sessionId} OR principal = ${`chat:${sessionId}`}`
  yield* sql`UPDATE chat_runs SET last_seq = NULL, client_id = NULL,
    metadata_json = json_set(metadata_json, '$.trace_removed_at',
      COALESCE(json_extract(metadata_json, '$.trace_removed_at'), ${now}))
    WHERE session_id = ${sessionId}`
  yield* sql`UPDATE automation_deliveries SET payload = json_set(payload, '$.destinationDeletedAt',
      COALESCE(json_extract(payload, '$.destinationDeletedAt'), ${now}))
    WHERE json_extract(payload, '$.sessionId') = ${sessionId}`
  yield* deleteStreamInTransaction(sql, sessionId)
})

export const SESSION_TREE_DELETION = {
  missing: "missing",
  active: "active",
  deleted: "deleted"
} as const

export const sessionDeletionTree = (
  sql: SqlClient.SqlClient,
  walk: {
    readonly name: string
    readonly from: Statement.Fragment
    readonly root?: true
  }
): Statement.Fragment =>
  sessionDescendants(sql, {
    ...walk,
    where: sql`child.session_type = 'agent' OR EXISTS (
        SELECT 1 FROM session_fork_requests AS fork
        WHERE fork.child_session_id = child.session_id
          AND ${sql.literal(disposableForkSql("fork"))})`,
    depth: { max: 64 }
  })

type SessionTreeDeletion =
  | { readonly kind: typeof SESSION_TREE_DELETION.missing }
  | { readonly kind: typeof SESSION_TREE_DELETION.active }
  | { readonly kind: typeof SESSION_TREE_DELETION.deleted; readonly sessions: number }

export const deleteSessionTree = Effect.fn("SqliteSession.deleteTree")(function* (
  sql: SqlClient.SqlClient,
  sessionEvents: SessionLifecycleEvents["Service"],
  root: Statement.Fragment
) {
  const rows = yield* sql<{ readonly session_id: string; readonly has_active_work: number }>`
    WITH RECURSIVE ${sessionDeletionTree(sql, {
      name: "owned",
      from: sql`SELECT session_id FROM sessions WHERE ${root}`
    })}
    SELECT s.session_id, ${sessionActiveWorkSql(sql, "s")} AS has_active_work
    FROM sessions AS s
    JOIN (SELECT session_id, MAX(depth) AS depth FROM owned GROUP BY session_id) AS owned
      ON owned.session_id = s.session_id
    ORDER BY owned.depth DESC`
  if (rows.length === 0)
    return { kind: SESSION_TREE_DELETION.missing } satisfies SessionTreeDeletion
  if (rows.some((row) => row.has_active_work !== 0))
    return { kind: SESSION_TREE_DELETION.active } satisfies SessionTreeDeletion
  for (const row of rows) {
    yield* deleteSessionOwnedData(sql, sessionEvents, row.session_id)
    yield* sql`DELETE FROM sessions WHERE session_id = ${row.session_id}`
  }
  return {
    kind: SESSION_TREE_DELETION.deleted,
    sessions: rows.length
  } satisfies SessionTreeDeletion
})
