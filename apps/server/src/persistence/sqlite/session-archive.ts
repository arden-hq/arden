import type { Row } from "effect/unstable/sql/SqlConnection"
import type { Statement as SessionBlockingWorkStatement } from "effect/unstable/sql/Statement"
import { DateTime, Effect } from "effect"
import { SqlClient, type Statement } from "effect/unstable/sql"
import { quoted } from "@arden-hq/std/count"

import type { MutationOperationIdentity } from "../tools/mutation-receipt.js"
import type { PendingArchive, SessionStore } from "../sessions/store.js"
import { activeRunStatusList, liveToolStatusList, unresolvedToolStatusList } from "./status-sets.js"
import { assertIndependentConversation } from "./space-jobs.js"
import { automationsOfChat, deleteAutomationsOfChat } from "./automation-authority.js"
import { captureMutationVersions } from "./mutation-links.js"
import { chatArrivalWaitingSql } from "./chat-queue.js"
import { deleteSessionTree, SESSION_TREE_DELETION } from "./session-tree-deletion.js"
import { mainSpaceId } from "./space-row.js"
import { nextId, type PersistenceDeps } from "./deps.js"
import { sessionDescendants } from "./tree-walk.js"
import { preserveSessionError, requireSessionId, storeError } from "./session-rows.js"
import { userAutomationSql } from "./authority-sql.js"

export const CONVERSATION_MOVE = {
  moved: "moved",
  onRunEnd: "on_run_end",
  missing: "missing"
} as const

type ConversationMove =
  | {
      readonly kind: typeof CONVERSATION_MOVE.moved
      readonly spaceId: string
      readonly spaceName: string
    }
  | {
      readonly kind: typeof CONVERSATION_MOVE.onRunEnd
      readonly spaceId: string
      readonly spaceName: string
    }
  | { readonly kind: typeof CONVERSATION_MOVE.missing }

interface MoveRequest {
  readonly sql: SqlClient.SqlClient
  readonly sessionId: string
  readonly spaceId: string | undefined
  readonly askingRunId: string | undefined
  readonly mutation?: MutationOperationIdentity | undefined
}

export const moveConversationInTransaction = Effect.fn("SessionSpaceMove.move")(function* ({
  sql,
  sessionId,
  spaceId: requested,
  askingRunId,
  mutation
}: MoveRequest) {
  yield* assertIndependentConversation({ sql, sessionId, operation: "move" })
  const session = (yield* sql<{ readonly space_id: string | null; readonly automation: number }>`
    SELECT space_id, origin_automation_id IS NOT NULL AS automation
    FROM sessions WHERE session_id = ${sessionId} AND archived_at IS NULL LIMIT 1`)[0]
  if (session === undefined) return { kind: CONVERSATION_MOVE.missing } satisfies ConversationMove
  if (session.automation === 1) {
    return yield* storeError(
      "move",
      "conflict",
      "A chat an Automation owns cannot move to another Space.",
      sessionId
    )
  }

  const spaceId = requested ?? (yield* mainSpaceId(sql))
  const spaceName = yield* liveSpaceName(sql, sessionId, spaceId)
  const active = yield* activeWork(sql, sessionId)
  if (active.length > 0) {
    if (askingRunId !== undefined && active.every((run) => run.run_id === askingRunId)) {
      yield* holdMove(sql, askingRunId, sessionId, spaceId, mutation)
      return { kind: CONVERSATION_MOVE.onRunEnd, spaceId, spaceName } satisfies ConversationMove
    }
    return yield* storeError(
      "move",
      "conflict",
      busyMessage(active, sessionId, askingRunId),
      sessionId
    )
  }

  const moved = yield* sql<{ readonly session_id: string }>`
    WITH RECURSIVE ${conversationSubtree(sql, sessionId)}
    UPDATE sessions SET space_id = ${spaceId}
    WHERE session_id IN (SELECT session_id FROM subtree) AND space_id IS NOT ${spaceId}
    RETURNING session_id`
  if (moved.length === 0)
    return { kind: CONVERSATION_MOVE.moved, spaceId, spaceName } satisfies ConversationMove
  const operationId = yield* nextId
  const memberIds = moved.map((row) => row.session_id)
  yield* sql`INSERT INTO session_membership_changes (session_id, version, operation_id)
    SELECT session_id, MAX(version), ${operationId} FROM session_revisions
    WHERE session_id IN ${sql.in(memberIds)} GROUP BY session_id`
  if (mutation !== undefined) {
    yield* sql`INSERT INTO session_mutation_links (session_id, version, run_id, tool_call_id)
      SELECT member.session_id, member.version, ${mutation.runId}, ${mutation.toolCallId}
      FROM session_membership_changes AS member
      WHERE member.operation_id = ${operationId}
        AND EXISTS (SELECT 1 FROM tool_calls WHERE run_id = ${mutation.runId}
          AND tool_call_id = ${mutation.toolCallId} AND changes_state = 1)`
  }
  return { kind: CONVERSATION_MOVE.moved, spaceId, spaceName } satisfies ConversationMove
})

export const applySpaceMoveAtRunEnd = Effect.fn("SessionSpaceMove.applyAtRunEnd")(
  function* ({ sql, runId }: { readonly sql: SqlClient.SqlClient; readonly runId: string }) {
    const move = (yield* sql<{
      readonly session_id: string
      readonly space_id: string | null
      readonly origin_run_id: string | null
      readonly origin_tool_call_id: string | null
    }>`
      SELECT json_extract(metadata_json, '$.space_move.session_id') AS session_id,
             json_extract(metadata_json, '$.space_move.space_id') AS space_id,
             json_extract(metadata_json, '$.space_move.origin_run_id') AS origin_run_id,
             json_extract(metadata_json, '$.space_move.origin_tool_call_id') AS origin_tool_call_id
      FROM chat_runs WHERE run_id = ${runId} AND json_type(metadata_json, '$.space_move') = 'object'`)[0]
    if (move === undefined) return
    yield* sql`UPDATE chat_runs SET metadata_json = json_remove(metadata_json, '$.space_move')
      WHERE run_id = ${runId}`
    const mutation =
      move.origin_run_id !== null && move.origin_tool_call_id !== null
        ? { runId: move.origin_run_id, toolCallId: move.origin_tool_call_id }
        : undefined
    const spaceId = move.space_id ?? undefined
    const next = (yield* activeWork(sql, move.session_id))[0]
    if (next !== undefined) {
      yield* holdMove(sql, next.run_id, move.session_id, spaceId, mutation)
      return
    }
    const moved = yield* moveConversationInTransaction({
      sql,
      sessionId: move.session_id,
      spaceId,
      askingRunId: undefined,
      mutation
    })
    return moved.kind === CONVERSATION_MOVE.moved ? mutation : undefined
  },
  (effect, { runId }) =>
    Effect.catchCause(effect, (cause) =>
      Effect.logWarning("Could not move a Chat when the run that asked ended", { runId, cause })
    )
)

interface ActiveRun {
  readonly run_id: string
  readonly session_id: string
  readonly name: string | null
}

const conversationSubtree = (sql: SqlClient.SqlClient, sessionId: string) =>
  sessionDescendants(sql, {
    name: "subtree",
    from: sql`SELECT session_id FROM sessions WHERE session_id = ${sessionId}`,
    where: sql`child.origin_automation_id IS NULL`
  })

const activeWork = (sql: SqlClient.SqlClient, sessionId: string) =>
  sql<ActiveRun>`
    WITH RECURSIVE ${conversationSubtree(sql, sessionId)}
    SELECT run.run_id, run.session_id, session.name
    FROM chat_runs AS run JOIN sessions AS session ON session.session_id = run.session_id
    WHERE run.session_id IN (SELECT session_id FROM subtree) AND run.status IN ${activeRunStatusList}
    ORDER BY run.started_at, run.run_id`

const holdMove = (
  sql: SqlClient.SqlClient,
  runId: string,
  sessionId: string,
  spaceId: string | undefined,
  mutation: MutationOperationIdentity | undefined
) =>
  sql`UPDATE chat_runs
    SET metadata_json = json_set(metadata_json, '$.space_move',
      json_object('session_id', ${sessionId}, 'space_id', ${spaceId ?? null},
        'origin_run_id', ${mutation?.runId ?? null}, 'origin_tool_call_id', ${mutation?.toolCallId ?? null}))
    WHERE run_id = ${runId}`

const liveSpaceName = Effect.fn("SessionSpaceMove.liveSpaceName")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  spaceId: string
) {
  const space = (yield* sql<{ readonly name: string }>`
    SELECT name FROM spaces WHERE space_id = ${spaceId} AND archived_at IS NULL LIMIT 1`)[0]
  if (space === undefined)
    return yield* storeError("move", "not_found", "Target Space not found", sessionId)
  return space.name
})

const MAX_NAMED_AGENTS = 3

const busyMessage = (
  active: ReadonlyArray<ActiveRun>,
  sessionId: string,
  askingRunId: string | undefined
): string => {
  const others = active.filter((run) => run.run_id !== askingRunId)
  const inChat = others.filter((run) => run.session_id === sessionId).length
  const agents = [
    ...new Set(
      others.filter((run) => run.session_id !== sessionId).map((run) => run.name ?? "untitled")
    )
  ]
  const named = agents.slice(0, MAX_NAMED_AGENTS).map((name) => quoted(name))
  const more = agents.length - named.length
  const parts = [
    ...(inChat === 0
      ? []
      : [askingRunId === undefined ? "a reply in this Chat" : "another reply in this Chat"]),
    ...(agents.length === 0
      ? []
      : [
          `${agents.length === 1 ? "agent" : "agents"} ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}`
        ])
  ]
  return `This Chat can't move while ${parts.join(" and ")} ${inChat + agents.length === 1 ? "is" : "are"} still running. Move it once that work is done.`
}

export const activeSessionRunPredicate = (
  sql: SqlClient.SqlClient
): SessionBlockingWorkStatement<Row> =>
  sql`EXISTS (
    SELECT 1 FROM chat_runs AS run
    WHERE run.session_id = s.session_id AND run.status IN ${activeRunStatusList})`

export const activeSessionExternalWorkPredicate = (
  sql: SqlClient.SqlClient
): SessionBlockingWorkStatement<Row> =>
  sql`(
    EXISTS (
      SELECT 1 FROM tool_calls AS tool_call
      WHERE tool_call.session_id = s.session_id
        AND tool_call.status IN ${unresolvedToolStatusList}
        AND (tool_call.status IN ${liveToolStatusList}
          OR (tool_call.status = 'uncertain' AND tool_call.changes_state = 1))
        AND EXISTS (
          SELECT 1 FROM chat_runs AS tool_run
          WHERE tool_run.run_id = tool_call.run_id AND tool_run.status IN ${activeRunStatusList})
    ) OR EXISTS (
      SELECT 1 FROM code_mode_scripts AS script
      WHERE script.origin_session_ref = s.public_ref AND script.status = 'running'))`

export const sessionBlockingWorkPredicate = (
  sql: SqlClient.SqlClient
): SessionBlockingWorkStatement<Row> =>
  sql`(${activeSessionRunPredicate(sql)} OR ${activeSessionExternalWorkPredicate(sql)})`

export const chatHasActiveWork = (
  sql: SqlClient.SqlClient,
  session: Statement.Fragment
): Statement.Statement<Row> => sql`(
  EXISTS (SELECT 1 FROM chat_runs AS active_run
    WHERE active_run.session_id = ${session}.session_id
      AND active_run.status IN ${activeRunStatusList})
  OR EXISTS (SELECT 1 FROM code_mode_scripts AS active_script
    WHERE active_script.origin_session_ref = ${session}.public_ref
      AND active_script.status = 'running'))`

export const makeSessionArchive = ({
  writer,
  reader,
  sessionEvents
}: Pick<PersistenceDeps, "writer" | "reader" | "sessionEvents">): Pick<
  SessionStore["Service"],
  "archive" | "restore" | "permanentDelete" | "archiveWhenIdle" | "pendingArchives"
> => {
  const sql = writer.sql
  const archive = Effect.fn("SqliteSessionStore.archive")(function* (
    sessionId: string,
    mutation?: MutationOperationIdentity
  ) {
    const validSessionId = yield* requireSessionId(sessionId, "archive")
    const archivedAt = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const recordVersions = yield* captureMutationVersions(sql, {
            domain: "session",
            id: validSessionId,
            identity: mutation
          })
          yield* assertIndependentConversation({
            sql,
            sessionId: validSessionId,
            operation: "archive"
          })
          const row = (yield* sql<{
            readonly session_id: string
            readonly has_active_work: number
          }>`
            SELECT s.session_id, ${chatHasActiveWork(sql, sql`s`)} AS has_active_work
            FROM sessions AS s WHERE s.session_id = ${validSessionId} AND s.archived_at IS NULL LIMIT 1`)[0]
          if (row === undefined) return false
          if (row.has_active_work !== 0) {
            return yield* storeError(
              "archive",
              "conflict",
              "A Session with active work cannot be archived",
              validSessionId
            )
          }
          yield* sql`UPDATE sessions SET archived_at = ${archivedAt}
            WHERE session_id = ${validSessionId} AND archived_at IS NULL`
          const automations = yield* deleteAutomationsOfChat({
            sql,
            sessionEvents,
            sessionId: validSessionId
          })
          if (automations.kind === "running") {
            return yield* storeError(
              "archive",
              "conflict",
              `Wait for ${automations.names.join(", ")} to finish its run before archiving its chat`,
              validSessionId
            )
          }
          yield* recordVersions
          return true
        })
      )
      .pipe(
        Effect.mapError(
          preserveSessionError("archive", "Could not complete session archive", validSessionId)
        )
      )
  })

  const restore = Effect.fn("SqliteSessionStore.restore")(function* (sessionId: string) {
    const validSessionId = yield* requireSessionId(sessionId, "restore")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const row = (yield* sql<{
            readonly session_id: string
            readonly archived_space: string | null
          }>`
            SELECT s.session_id,
              CASE WHEN space.archived_at IS NOT NULL THEN space.name END AS archived_space
            FROM sessions AS s LEFT JOIN spaces AS space ON space.space_id = s.space_id
            WHERE s.session_id = ${validSessionId} AND s.archived_at IS NOT NULL LIMIT 1`)[0]
          if (row === undefined) return false
          if (row.archived_space !== null) {
            return yield* storeError(
              "restore",
              "conflict",
              `Restore the Space ${row.archived_space} to bring this chat back`,
              validSessionId
            )
          }
          yield* sql`UPDATE sessions SET archived_at = NULL
            WHERE session_id = ${validSessionId} AND archived_at IS NOT NULL`
          return true
        })
      )
      .pipe(
        Effect.mapError(
          preserveSessionError("restore", "Could not complete session restore", validSessionId)
        )
      )
  })

  const permanentDelete = Effect.fn("SqliteSessionStore.permanentDelete")(function* (
    sessionId: string
  ) {
    const validSessionId = yield* requireSessionId(sessionId, "delete")
    return yield* writer
      .transact(
        Effect.gen(function* () {
          const bound = (yield* sql<{ readonly name: string }>`
            SELECT space.name
            FROM space_conversations AS conv
            JOIN spaces AS space ON space.space_id = conv.space_id
            WHERE conv.session_id = ${validSessionId} LIMIT 1`)[0]
          if (bound !== undefined) {
            return yield* storeError(
              "delete",
              "conflict",
              `Delete or restore the Space ${bound.name} before deleting its main conversation`,
              validSessionId
            )
          }
          const deleted = yield* deleteSessionTree(
            sql,
            sessionEvents,
            sql`session_id = ${validSessionId} AND archived_at IS NOT NULL`
          )
          if (deleted.kind === SESSION_TREE_DELETION.missing) return false
          if (deleted.kind === SESSION_TREE_DELETION.active) {
            return yield* storeError(
              "delete",
              "conflict",
              "A Session with active work cannot be permanently deleted",
              validSessionId
            )
          }
          return true
        })
      )
      .pipe(
        Effect.mapError(
          preserveSessionError("delete", "Could not permanently delete session", validSessionId)
        )
      )
  })

  const archiveWhenIdle = Effect.fn("SqliteSessionStore.archiveWhenIdle")(function* (
    sessionId: string,
    mutation: MutationOperationIdentity
  ) {
    const validSessionId = yield* requireSessionId(sessionId, "archive")
    const requestedAt = DateTime.formatIso(yield* DateTime.now)
    return yield* writer
      .transact(
        Effect.gen(function* () {
          yield* assertIndependentConversation({
            sql,
            sessionId: validSessionId,
            operation: "archive"
          })
          const automations = yield* automationsOfChat(sql, validSessionId)
          if (automations.length > 0) {
            return {
              kind: "automations",
              names: automations.map((automation) => automation.name)
            } as const
          }
          const rows = yield* sql<{ readonly session_id: string }>`
            INSERT INTO session_pending_archives (session_id, run_id, tool_call_id, requested_at)
            SELECT session_id, ${mutation.runId}, ${mutation.toolCallId}, ${requestedAt}
            FROM sessions WHERE session_id = ${validSessionId} AND archived_at IS NULL
            ON CONFLICT (session_id) DO UPDATE SET run_id = excluded.run_id,
              tool_call_id = excluded.tool_call_id, requested_at = excluded.requested_at
            RETURNING session_id`
          return rows.length > 0 ? ({ kind: "kept" } as const) : ({ kind: "gone" } as const)
        })
      )
      .pipe(
        Effect.mapError(
          preserveSessionError(
            "archive",
            "Could not keep the chat's archive for when its work ends",
            validSessionId
          )
        )
      )
  })

  const pendingArchives = Effect.fn("SqliteSessionStore.pendingArchives")(function* () {
    yield* writer
      .transact(
        sql`DELETE FROM session_pending_archives
          WHERE EXISTS (SELECT 1 FROM scheduled_tasks AS task
            WHERE task.thread_id = session_pending_archives.session_id
              AND ${userAutomationSql("task")})`
      )
      .pipe(
        Effect.mapError(
          preserveSessionError("archive", "Could not keep chats with Automations open")
        )
      )
    const rows = yield* reader<{
      readonly session_id: string
      readonly run_id: string
      readonly tool_call_id: string
    }>`
      SELECT pending.session_id, pending.run_id, pending.tool_call_id
      FROM session_pending_archives AS pending
      WHERE NOT ${chatArrivalWaitingSql(reader, reader`pending.session_id`)}
      ORDER BY pending.requested_at, pending.session_id`.pipe(
      Effect.mapError(
        preserveSessionError("archive", "Could not read the chats waiting to archive")
      )
    )
    return rows.map((row): PendingArchive => ({
      sessionId: row.session_id,
      mutation: { runId: row.run_id, toolCallId: row.tool_call_id }
    }))
  })

  return { archive, restore, permanentDelete, archiveWhenIdle, pendingArchives }
}
