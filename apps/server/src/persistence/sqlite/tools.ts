import type { RuntimeApprovalSnapshot } from "@arden-hq/protocol/chat"
import type { SqlClient } from "effect/unstable/sql"
import { Effect, Option, Predicate, Schema } from "effect"
import { SESSION_TYPE } from "@arden-hq/protocol/sessions"

import type { PersistenceDeps } from "./deps.js"
import { CODE_MODE_TOOL, nestedCallNesting, SPAWN_AGENT_TOOL } from "../tools/tool-roles.js"
import { JsonObjectSchema } from "../json.js"
import {
  PENDING_DECISION_OPERATION,
  type PendingDecisionOperation,
  TOOL_STORE_FAILURE,
  ToolExecutionStore
} from "../tools/store.js"
import {
  approvalCard,
  approvalDiff,
  approvalPreview,
  askerOf,
  storedRulePlaces
} from "./run-authority.js"
import { buildApprovalActions } from "../tools/approval-actions.js"
import { decisionLineageSql } from "../schema/decision-visibility.js"
import { decodeJson } from "./json.js"
import { disposableForkSql } from "../schema/fork-disposition.js"
import { grantFolderOf } from "../permissions/grant-folder.js"
import { makeToolApprovalResolve } from "./tool-approval-resolve.js"
import { makeToolCoordinatorSuspend } from "./tool-approvals.js"
import { makeToolDescends } from "./script-journal.js"
import { makeToolExecutions } from "./tool-executions.js"
import { pendingDecisionCards, visiblePendingDecisionCards } from "./run-question-read.js"
import { refreshChangeEvidence, withNestedCallFacts, withScriptState } from "./mutation-links.js"
import { resultToolStatusList } from "./status-sets.js"
import { sessionAncestors, sessionDescendants } from "./tree-walk.js"
import { storedApprovalPresentation } from "../tools/approval-draft.js"
import {
  type AgentAssignment,
  type LedgerToolCallInput,
  type ToolExecutionHistoryInput,
  type ToolExecutionResultMetadata,
  ToolHistoryQueries
} from "../tools/history-queries.js"
import {
  type ApprovalRow,
  decodePendingConnection,
  loadFullResult,
  mapToolError,
  OMITTING_ROW_SQL,
  PersistedToolResultSchema,
  preserveToolError,
  TOOL_APPROVAL_KIND,
  toolError,
  withWholeDataAndHost
} from "./tool-rows.js"

const DescendantSessionIdsSchema = Schema.Array(Schema.NonEmptyString)

const APPROVAL_COLUMNS = `run_id, session_id, tool_call_id, tool_name, action, scope,
  preview, diff, status, requested_at, resolved_at, expires_at,
  result_feedback, kind, payload_json, resolution_json, source`

const decisionFilterSql = (db: SqlClient.SqlClient, connection: boolean) =>
  connection
    ? db`json_extract(payload_json, '$.approval_data._tag') = 'ConnectionRequired'`
    : db`COALESCE(json_extract(payload_json, '$.approval_data._tag'), '') != 'ConnectionRequired'`

const operationFor = (connection: boolean): PendingDecisionOperation =>
  connection ? PENDING_DECISION_OPERATION.connections : PENDING_DECISION_OPERATION.approvals

const decodePendingApprovals = (rows: ReadonlyArray<ApprovalRow>) =>
  Effect.forEach(
    rows,
    Effect.fn("SqliteToolExecutionStore.decodePendingApproval")(function* (row) {
      if (row.kind !== TOOL_APPROVAL_KIND.approval && row.kind !== TOOL_APPROVAL_KIND.outcome)
        return yield* toolError(
          "pending_approvals",
          "corrupt",
          "Stored tool approval kind is invalid"
        )
      const id = { runId: row.run_id, toolCallId: row.tool_call_id }
      const payload = yield* decodeJson(JsonObjectSchema, row.payload_json).pipe(
        Effect.mapError(
          mapToolError(
            "pending_approvals",
            "corrupt",
            "Stored tool approval payload is corrupt",
            id
          )
        )
      )
      const rulePlaces = storedRulePlaces(payload)
      const source = row.source ?? "run"
      const canAttachFolderToSpace = payload["can_attach_folder_to_space"] === true
      const presentation = storedApprovalPresentation(payload.presentation)
      return {
        tool_id: row.tool_call_id,
        tool_name: row.tool_name,
        source,
        preview: approvalPreview(row.preview),
        diff: approvalDiff(row.diff),
        status: "pending",
        requested_at: row.requested_at,
        run_id: row.run_id,
        session_id: row.session_id,
        action: row.action,
        rule_places: rulePlaces,
        can_attach_folder_to_space: canAttachFolderToSpace,
        grant_folder: grantFolderOf(row.tool_name, payload.approval_data),
        card: approvalCard(presentation),
        asker: askerOf(row.work_json ?? null),
        actions: buildApprovalActions({
          toolName: row.tool_name,
          action: row.action,
          kind: row.kind,
          source,
          preview: row.preview,
          diff: row.diff,
          presentation,
          rulePlaces,
          canAttachFolderToSpace
        })
      } satisfies RuntimeApprovalSnapshot
    })
  )

const decodePendingConnections = (rows: ReadonlyArray<ApprovalRow>) =>
  Effect.forEach(
    rows,
    Effect.fn("SqliteToolExecutionStore.decodePendingConnectionRow")(function* (row) {
      const decision = yield* decodePendingConnection(row, PENDING_DECISION_OPERATION.connections)
      if (decision === null)
        return yield* toolError(
          PENDING_DECISION_OPERATION.connections,
          "corrupt",
          "Stored pending connection is missing recovery data",
          { runId: row.run_id, toolCallId: row.tool_call_id }
        )
      return decision
    })
  )

const indexedVisibilityReady = Effect.fn("SqliteToolExecutionStore.indexedVisibilityReady")(
  function* (db: SqlClient.SqlClient, viewerSessionId: string, op: PendingDecisionOperation) {
    const [backfill] = yield* db<{ readonly finished_at: string | null }>`
      SELECT finished_at FROM data_backfills WHERE name = 'pending_decision_visibility_v2'`.pipe(
      Effect.mapError(
        mapToolError("pending_approvals", "storage", "Could not read decision index readiness")
      )
    )
    if (backfill?.finished_at == null) return false
    const unresolved = yield* db`
      WITH RECURSIVE sources(session_id, source_kind, decision_kind) AS (
        SELECT source.session_id,
          CASE WHEN source.delivery_mode = 'deferred' THEN 'deferred' ELSE 'run' END, source.kind
        FROM pending_decision_visibility_unresolved AS unresolved
        JOIN pending_approvals AS source ON source.run_id = unresolved.run_id
          AND source.tool_call_id = unresolved.tool_call_id
        WHERE source.status = 'pending'
          AND CASE WHEN json_valid(source.payload_json) THEN ${
            op === PENDING_DECISION_OPERATION.connections
              ? db`json_extract(source.payload_json, '$.approval_data._tag') = 'ConnectionRequired'`
              : db`COALESCE(json_extract(source.payload_json, '$.approval_data._tag'), '') != 'ConnectionRequired'`
          } ELSE 1 END
      ), ${sessionAncestors(db, {
        name: "lineage",
        from: db`SELECT session_id FROM sources JOIN sessions USING(session_id)`,
        where: db`child.session_type = 'agent'`,
        root: true
      })}
      SELECT 1 FROM lineage WHERE session_id = ${viewerSessionId}
      UNION ALL
      SELECT 1 FROM lineage
      JOIN sessions AS session ON session.session_id = lineage.session_id
      JOIN sources AS source ON source.session_id = lineage.root_session_id
      JOIN session_fork_requests AS fork ON fork.child_session_id = lineage.session_id
        AND fork.state = 'ready' AND json_valid(fork.request_json)
        AND ${db.literal(disposableForkSql("fork"))}
      JOIN sessions AS owner ON owner.session_id = fork.source_session_id AND owner.session_type = 'chat'
      WHERE session.session_type = 'chat' AND source.source_kind = 'run'
        AND source.decision_kind = 'tool_outcome' AND owner.session_id = ${viewerSessionId} LIMIT 1`.pipe(
      Effect.mapError(mapToolError(op, "storage", "Could not check unresolved decision ownership"))
    )
    if (unresolved.length > 0)
      return yield* toolError(op, "corrupt", "Stored decision ownership is invalid")
    return true
  }
)

const orderedDecisionRows = (rows: ReadonlyArray<ApprovalRow>) =>
  [...rows].sort(
    (a, b) =>
      a.requested_at.localeCompare(b.requested_at) ||
      a.run_id.localeCompare(b.run_id) ||
      a.tool_call_id.localeCompare(b.tool_call_id) ||
      (a.source ?? "run").localeCompare(b.source ?? "run")
  )

const validatePendingLineage = Effect.fn("SqliteToolExecutionStore.validatePendingLineage")(
  function* (
    db: SqlClient.SqlClient,
    rows: ReadonlyArray<ApprovalRow>,
    op: PendingDecisionOperation
  ) {
    for (const sourceSessionId of new Set(rows.map((row) => row.session_id))) {
      const lineage = yield* db
        .unsafe<{ readonly session_type: string; readonly edge_valid: number }>(
          decisionLineageSql("?"),
          [sourceSessionId]
        )
        .pipe(Effect.mapError(mapToolError(op, "storage", "Could not check decision ownership")))
      if (
        lineage.length === 0 ||
        lineage.some((row) => row.edge_valid !== 1) ||
        !lineage.some((row) => row.session_type !== SESSION_TYPE.agent)
      )
        return yield* toolError(op, "corrupt", "Stored decision ownership is invalid")
    }
  }
)

interface ToolHistoryResultRow {
  readonly run_id: string
  readonly changes_state: number
  readonly tool_call_id: string
  readonly tool_name: string
  readonly result_json: string
  readonly omitting_json: string | null
  readonly started_at: string
  readonly ended_at: string | null
}

const ToolExecutionHistoryInputSchema = Schema.Struct({
  sessionId: Schema.NonEmptyString,
  toolCallIds: Schema.Array(Schema.NonEmptyString)
})

const PendingConnectionLookupSchema = Schema.Struct({
  runId: Schema.NonEmptyString,
  toolCallId: Schema.NonEmptyString
})

const ToolHistoryMetadataSchema = Schema.Struct({
  is_error: PersistedToolResultSchema.fields.is_error,
  retryable: PersistedToolResultSchema.fields.retryable,
  data: PersistedToolResultSchema.fields.data,
  host: PersistedToolResultSchema.fields.host
})

const makeToolHistory = ({
  reader: historySql,
  writer
}: Pick<PersistenceDeps, "reader" | "writer">) => {
  const sql = writer.sql

  const loadSessionDecisions = Effect.fn("SqliteToolExecutionStore.loadSessionDecisions")(
    function* (sessionId: string, connection: boolean) {
      const op = operationFor(connection)
      const validSessionId = yield* Schema.decodeUnknownEffect(Schema.NonEmptyString)(
        sessionId
      ).pipe(Effect.mapError(mapToolError(op, "invalid", "Invalid session id")))
      const msg = connection
        ? "Could not list pending connections"
        : "Could not list pending tool approvals"
      const rows = yield* historySql<ApprovalRow>`
        SELECT ${historySql.literal(APPROVAL_COLUMNS)} FROM (${pendingDecisionCards(historySql)})
        WHERE session_id = ${validSessionId} AND ${decisionFilterSql(historySql, connection)}
        ORDER BY requested_at, run_id, tool_call_id`.pipe(
        Effect.mapError(mapToolError(op, "storage", msg))
      )
      yield* validatePendingLineage(historySql, rows, op)
      return rows
    }
  )

  const loadDescendantDecisions = Effect.fn("SqliteToolExecutionStore.loadDescendantDecisions")(
    function* (sessionId: string, connection: boolean) {
      const op = operationFor(connection)
      const msg = connection
        ? "Could not list pending connections"
        : "Could not list pending tool approvals"
      if (yield* indexedVisibilityReady(historySql, sessionId, op)) {
        return yield* historySql<ApprovalRow>`
          SELECT ${historySql.literal(APPROVAL_COLUMNS)}, work_json
          FROM (${visiblePendingDecisionCards(historySql, sessionId)})
          WHERE session_id != ${sessionId} AND ${decisionFilterSql(historySql, connection)}
          ORDER BY requested_at, run_id, tool_call_id, source`.pipe(
          Effect.mapError(mapToolError(op, "storage", msg))
        )
      }
      const descendantRows = yield* historySql<{ readonly session_id: string }>`
        WITH RECURSIVE ${sessionDescendants(historySql, {
          name: "descendants",
          from: historySql`SELECT session_id FROM sessions WHERE session_id = ${sessionId}`,
          where: historySql`child.session_type = 'agent'`
        })}
        SELECT session_id FROM descendants WHERE session_id != ${sessionId}`.pipe(
        Effect.mapError(
          mapToolError("pending_approvals", "storage", "Could not list child agent sessions")
        )
      )
      const ids = yield* Schema.decodeUnknownEffect(DescendantSessionIdsSchema)(
        descendantRows.map((r) => r.session_id)
      ).pipe(Effect.mapError(mapToolError(op, "invalid", "Invalid session id")))
      const sideRows = yield* historySql<ApprovalRow>`
        WITH RECURSIVE ${sessionDescendants(historySql, {
          name: "side_tree",
          from: historySql`SELECT fork.child_session_id AS session_id FROM session_fork_requests AS fork
            CROSS JOIN sessions AS side ON side.session_id = fork.child_session_id AND side.session_type = 'chat'
            WHERE fork.source_session_id = ${sessionId} AND fork.state = 'ready'
              AND json_valid(fork.request_json) AND ${historySql.literal(disposableForkSql("fork"))}`,
          where: historySql`child.session_type = 'agent'`
        })}
        SELECT ${historySql.literal(APPROVAL_COLUMNS)} FROM (${pendingDecisionCards(historySql)})
        WHERE session_id IN (SELECT session_id FROM side_tree)
          AND source = 'run' AND kind = 'tool_outcome' AND ${decisionFilterSql(historySql, connection)}
        ORDER BY requested_at, run_id, tool_call_id`.pipe(
        Effect.mapError(mapToolError(op, "storage", "Could not load Side outcome recovery"))
      )
      const rows =
        ids.length === 0
          ? []
          : yield* historySql<ApprovalRow>`
              SELECT ${historySql.literal(APPROVAL_COLUMNS)} FROM (${pendingDecisionCards(historySql)})
              WHERE session_id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))
                AND ${decisionFilterSql(historySql, connection)}
              ORDER BY session_id, requested_at, run_id, tool_call_id`.pipe(
              Effect.mapError(mapToolError(op, "storage", msg))
            )
      const all = [...rows, ...sideRows]
      yield* validatePendingLineage(historySql, all, op)
      return orderedDecisionRows(all)
    }
  )

  return {
    history: {
      pendingApprovals: (sessionId: string) =>
        loadSessionDecisions(sessionId, false).pipe(Effect.flatMap(decodePendingApprovals)),
      pendingDescendantApprovals: (sessionId: string) =>
        loadDescendantDecisions(sessionId, false).pipe(Effect.flatMap(decodePendingApprovals)),
      pendingConnections: (sessionId: string) =>
        loadSessionDecisions(sessionId, true).pipe(Effect.flatMap(decodePendingConnections)),
      pendingDescendantConnections: (sessionId: string) =>
        loadDescendantDecisions(sessionId, true).pipe(Effect.flatMap(decodePendingConnections)),
      agentAssignment: Effect.fn("SqliteToolExecutionStore.agentAssignment")(
        function* (sessionId: string) {
          const [assignment] = yield* historySql<AgentAssignment>`
            SELECT parent.public_ref AS fromSessionRef, child.public_ref AS toSessionRef,
                   call.tool_call_id AS toolCallId, json_extract(call.arguments_json, '$.task') AS task
            FROM sessions AS child
            JOIN sessions AS parent ON parent.session_id = child.parent_session_id
            JOIN tool_calls AS call ON call.run_id = child.parent_run_id
              AND call.session_id = parent.session_id AND call.tool_call_id = child.parent_tool_call_id
            WHERE child.session_id = ${sessionId} AND child.session_type = 'agent'
              AND call.tool_name = ${SPAWN_AGENT_TOOL}
              AND json_type(call.arguments_json, '$.task') = 'text' LIMIT 1`
          return assignment === undefined
            ? undefined
            : { ...assignment, task: assignment.task.trim() }
        },
        Effect.mapError(mapToolError("history", "storage", "Could not read the agent's assignment"))
      ),
      historyResultMetadata: Effect.fn("SqliteToolExecutionStore.historyResultMetadata")(
        function* (input: ToolExecutionHistoryInput) {
          const decoded = yield* Schema.decodeUnknownEffect(ToolExecutionHistoryInputSchema)(
            input,
            {
              onExcessProperty: "error"
            }
          ).pipe(Effect.mapError(mapToolError("history", "invalid", "Invalid tool history lookup")))
          const toolCallIds = [...new Set(decoded.toolCallIds)]
          if (toolCallIds.length === 0) return new Map()
          const rows = yield* historySql<ToolHistoryResultRow>`
            SELECT run_id, tool_call_id, tool_name, changes_state,
                   json_remove(result_json, '$.content', '$.preview', '$.model_content', '$.message_extras') AS result_json,
                   ${historySql.literal(OMITTING_ROW_SQL)} AS omitting_json, started_at, ended_at
            FROM tool_calls
            WHERE session_id = ${decoded.sessionId} AND tool_call_id IN ${historySql.in(toolCallIds)}
              AND status IN ${resultToolStatusList} AND result_json IS NOT NULL
            ORDER BY started_at`
          const entries = yield* Effect.forEach(
            rows,
            Effect.fn("SqliteToolExecutionStore.decodeHistoryResultMetadata")(function* (row) {
              const id = { runId: row.run_id, toolCallId: row.tool_call_id }
              const stored = yield* decodeJson(ToolHistoryMetadataSchema, row.result_json).pipe(
                Effect.mapError(
                  mapToolError("history", "corrupt", "Stored tool result is corrupt", id)
                )
              )
              const result = yield* writer
                .withToolResults(withWholeDataAndHost(stored, row.omitting_json))
                .pipe(Effect.mapError((c) => toolError("history", "storage", c.message)))
              const refreshed = yield* refreshChangeEvidence(
                historySql,
                { ...id, changesState: row.changes_state === 1 },
                { content: "", preview: "", ...result }
              )
              const nesting = nestedCallNesting(row.tool_name)
              let projectedData = refreshed.data
              if (nesting !== undefined) {
                const nested = yield* withNestedCallFacts(
                  historySql,
                  id,
                  refreshed.data ?? {},
                  nesting
                )
                projectedData =
                  row.tool_name === CODE_MODE_TOOL
                    ? yield* withScriptState(historySql, nested)
                    : nested
              }
              const ms =
                row.ended_at === null
                  ? undefined
                  : Date.parse(row.ended_at) - Date.parse(row.started_at)
              return [
                row.tool_call_id,
                {
                  isError: result.is_error === true,
                  retryable: result.retryable ?? null,
                  ...(projectedData === undefined || projectedData === null
                    ? {}
                    : { data: projectedData }),
                  ...(ms === undefined || !Number.isFinite(ms) || ms < 0 ? {} : { durationMs: ms })
                } satisfies ToolExecutionResultMetadata
              ] as const
            })
          )
          return new Map(entries)
        },
        Effect.mapError(
          preserveToolError("history", undefined, "Could not read tool result metadata")
        )
      ),
      ledgerToolCall: Effect.fn("SqliteToolExecutionStore.ledgerToolCall")(function* (
        input: LedgerToolCallInput
      ) {
        const [row] = yield* historySql<{
          readonly tool_name: string
          readonly arguments_json: string
          readonly result_json: string
        }>`SELECT call.tool_name, call.arguments_json, call.result_json
          FROM tool_calls AS call
          JOIN chat_runs AS run ON run.run_id = call.run_id AND run.session_id = call.session_id
          WHERE call.session_id = ${input.sessionId} AND call.tool_call_id = ${input.toolCallId}
            AND json_extract(run.metadata_json, '$.turn_id') = ${input.turnId}
            AND call.status IN ${resultToolStatusList} LIMIT 1`.pipe(
          Effect.mapError(mapToolError("history", "storage", "Could not read the tool call"))
        )
        if (row === undefined) return undefined
        const result = yield* writer
          .withToolResults(loadFullResult(row.result_json))
          .pipe(Effect.mapError((c) => toolError("history", "storage", c.message, undefined, c)))
        return {
          name: row.tool_name,
          arguments: row.arguments_json,
          result: result.content,
          isError: result.is_error === true
        }
      })
    },
    priorResults: Effect.fn("SqliteToolExecutionStore.priorResults")(
      function* (input: { readonly sessionId: string; readonly toolName: string }) {
        const rows = yield* sql<{ readonly run_id: string; readonly result_json: string }>`
          SELECT run_id, result_json FROM tool_calls
          WHERE session_id = ${input.sessionId} AND tool_name = ${input.toolName}
            AND status = 'completed' AND result_json IS NOT NULL
          ORDER BY started_at, tool_call_id`
        const results: Array<{ runId: string; data: Readonly<Record<string, unknown>> }> = []
        for (const row of rows) {
          const res = yield* writer
            .withToolResults(loadFullResult(row.result_json))
            .pipe(Effect.option)
          const data = Option.isSome(res) ? res.value.data : undefined
          if (data != null) results.push({ runId: row.run_id, data })
        }
        return results
      },
      Effect.mapError(mapToolError("history", "storage", "Could not load prior tool results"))
    ),
    pendingConnection: Effect.fn("SqliteToolExecutionStore.pendingConnection")(function* (input: {
      readonly runId: string
      readonly toolCallId: string
    }) {
      const decoded = yield* Schema.decodeUnknownEffect(PendingConnectionLookupSchema)(input, {
        onExcessProperty: "error"
      }).pipe(
        Effect.mapError(
          mapToolError("pending_connections", "invalid", "Invalid pending connection lookup", input)
        )
      )
      const [row] = yield* sql<ApprovalRow>`
          SELECT ${sql.literal(APPROVAL_COLUMNS)} FROM (${pendingDecisionCards(sql)})
          WHERE run_id = ${decoded.runId} AND tool_call_id = ${decoded.toolCallId}
            AND ${decisionFilterSql(sql, true)} LIMIT 1`.pipe(
        Effect.mapError(
          mapToolError(
            "pending_connections",
            "storage",
            "Could not read pending connection",
            decoded
          )
        )
      )
      if (row === undefined) return null
      yield* validatePendingLineage(sql, [row], "pending_connections")
      return yield* decodePendingConnection(row, "pending_connections")
    }),
    allPendingConnections: Effect.fn("SqliteToolExecutionStore.allPendingConnections")(
      function* () {
        const rows = yield* sql<ApprovalRow>`
        SELECT ${sql.literal(APPROVAL_COLUMNS)} FROM (${pendingDecisionCards(sql)})
        WHERE ${decisionFilterSql(sql, true)} ORDER BY requested_at, run_id, tool_call_id`.pipe(
          Effect.mapError(
            mapToolError("pending_connections", "storage", "Could not list pending connections")
          )
        )
        const decisions = yield* Effect.forEach(rows, (row) =>
          validatePendingLineage(sql, [row], "pending_connections").pipe(
            Effect.andThen(decodePendingConnections([row])),
            Effect.map((list) => list[0]),
            Effect.catchTag("ToolExecutionStoreError", (error) => {
              if (error.reason !== TOOL_STORE_FAILURE.corrupt) return Effect.fail(error)
              return Effect.logWarning("Connection resume skipped a corrupt paused call", {
                runId: row.run_id,
                toolId: row.tool_call_id,
                sessionId: row.session_id,
                source: row.source,
                reason: error.reason,
                message: error.message
              }).pipe(Effect.as(undefined))
            })
          )
        )
        return decisions.filter(Predicate.isNotUndefined)
      }
    )
  }
}

export const makeToolStores = (
  deps: Pick<PersistenceDeps, "reader" | "writer" | "chatEvents" | "sessionEvents"> & {
    readonly dataDir: string | null
  }
): {
  readonly executions: ToolExecutionStore["Service"]
  readonly history: ToolHistoryQueries["Service"]
} => {
  const { history, priorResults, pendingConnection, allPendingConnections } = makeToolHistory(deps)
  return {
    executions: ToolExecutionStore.of({
      ...makeToolExecutions(deps),
      suspend: makeToolCoordinatorSuspend(deps),
      descends: makeToolDescends(deps),
      resolve: makeToolApprovalResolve(deps),
      priorResults,
      pendingConnection,
      allPendingConnections
    }),
    history: ToolHistoryQueries.of({
      ...history,
      calledTool: Effect.fn("SqliteToolExecutionStore.calledTool")(function* (input) {
        const [row] = yield* deps.writer.sql<{ readonly tool_name: string }>`
          SELECT tool_name FROM tool_calls
          WHERE run_id = ${input.runId} AND tool_call_id = ${input.toolCallId} LIMIT 1`.pipe(
          Effect.mapError(mapToolError("resolve", "storage", "Could not read the tool call", input))
        )
        return row?.tool_name
      })
    })
  }
}
