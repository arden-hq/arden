import type { GoogleServiceId } from "@arden-hq/protocol/google"
import type { SqlClient } from "effect/unstable/sql"
import { DateTime, Effect, Schema } from "effect"
import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { isActiveRunStatus, TOOL_TITLE } from "@arden-hq/protocol/runs"
import { journalRecordsSql } from "@arden-hq/journal/effect"

import type { EndingRecord } from "../runs/ending.js"
import type { ExecutionOutcomeKind } from "../runs/outcome-verdict.js"
import type { PersistenceDeps, Writer } from "./deps.js"
import { JsonObjectSchema } from "../json.js"
import { RunPolicySchema } from "../../execution/policy.js"
import { activeRunStatusList } from "./status-sets.js"
import { decodeJson } from "./json.js"
import { decodeStoredChatEvent } from "../events/stored-chat-event.js"
import { journalRunIdSql } from "./journal-retention.js"
import { parkedOnQuota, quotaPauseUntil } from "./run-wait.js"
import { readCause } from "./run-cause.js"
import { readMemoryContext, readRunAuthority } from "./run-authority.js"
import { readRunLiveness, runMayActSql } from "./run-liveness.js"
import { runAncestors, sessionDescendants } from "./tree-walk.js"
import {
  type ActiveRunSnapshot,
  ActiveRunSnapshotSchema,
  type ChatWork,
  type ChatWorkRunKind,
  RunDataCorruptionError,
  type RunEventPageInput,
  type RunEventPageRecord,
  type RunListInput,
  type RunProgressRecord,
  RunQueries,
  RunQueryError,
  type SessionRunReference
} from "../runs/queries.js"
import { type ChatRunRecord, ChatRunRecordSchema } from "../runs/model.js"
import { userAutomationSql } from "./authority-sql.js"

const ActivityEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literal("TOOL_CALL_START"),
    tool_call_id: Schema.NonEmptyString,
    title: Schema.NullOr(Schema.String)
  }),
  Schema.Struct({
    type: Schema.Literals(["TOOL_CALL_END", "TOOL_CALL_RESULT"]),
    tool_call_id: Schema.NonEmptyString
  }),
  Schema.Struct({
    type: Schema.Literal("model_response_reset"),
    tool_call_ids: Schema.Array(Schema.NonEmptyString)
  })
])

const makeRunProgressQuery = ({
  sql,
  get,
  snapshot
}: {
  readonly sql: SqlClient.SqlClient
  readonly get: RunQueries["Service"]["get"]
  readonly snapshot: Writer["snapshot"]
}) =>
  Effect.fn("SqliteRunQueries.progress")(
    function* (runId: string) {
      const run = yield* get(runId)
      if (run === null) return null
      const checkpoint = run.lastSequence ?? 0
      const [newest] = yield* sql<{ readonly sequence: number }>`
    SELECT sequence FROM ${journalRecordsSql(sql)}
    WHERE stream_id = ${run.sessionId} AND sequence > ${checkpoint}
      AND ${journalRunIdSql(sql)} = ${run.runId}
    ORDER BY sequence DESC LIMIT 1
  `
      const base = {
        run_id: run.runId,
        session_id: run.sessionId,
        status: run.status,
        started_at: DateTime.formatIso(run.startedAt),
        through_sequence: Math.max(newest?.sequence ?? 0, checkpoint),
        trace_removed: run.metadata.trace_removed_at != null
      }
      if (base.trace_removed || !isActiveRunStatus(run.status)) {
        return { ...base, active_tools: [] } satisfies RunProgressRecord
      }
      const rows = yield* sql<{ readonly data_json: string }>`
    SELECT CASE WHEN event_type = 'model_response_reset'
      THEN json_object('type', event_type, 'tool_call_ids', json_extract(data_json, '$.tool_call_ids'))
      ELSE json_object('type', event_type, 'tool_call_id', json_extract(data_json, '$.tool_call_id'),
        'title', COALESCE(json_extract(data_json, '$.title.text'), json_extract(data_json, '$.display_title'))) END AS data_json
    FROM ${journalRecordsSql(sql)}
    WHERE stream_id = ${run.sessionId}
      AND sequence <= ${base.through_sequence}
      AND sequence >= COALESCE((
        SELECT sequence FROM ${journalRecordsSql(sql)}
        WHERE stream_id = ${run.sessionId} AND sequence <= ${base.through_sequence}
          AND event_type = 'RUN_STARTED'
          AND ${journalRunIdSql(sql)} = ${run.runId}
        ORDER BY sequence DESC LIMIT 1
      ), 0)
      AND ${journalRunIdSql(sql)} = ${run.runId}
      AND event_type IN ('TOOL_CALL_START', 'TOOL_CALL_END', 'TOOL_CALL_RESULT', 'model_response_reset')
    ORDER BY sequence ASC
  `
      const active = new Map<string, RunProgressRecord["active_tools"][number]>()
      for (const row of rows) {
        const event = yield* decodeJson(ActivityEventSchema, row.data_json).pipe(
          Effect.mapError(
            (cause) =>
              new RunDataCorruptionError({ runId, message: "Run activity is corrupt", cause })
          )
        )
        switch (event.type) {
          case SERVER_EVENT_TYPE.toolCallStart:
            active.set(event.tool_call_id, {
              tool_call_id: event.tool_call_id,
              title:
                event.title === null
                  ? { kind: TOOL_TITLE.untitled }
                  : { kind: TOOL_TITLE.titled, title: event.title }
            })
            break
          case SERVER_EVENT_TYPE.toolCallEnd:
          case SERVER_EVENT_TYPE.toolCallResult:
            active.delete(event.tool_call_id)
            break
          case SERVER_EVENT_TYPE.modelResponseReset:
            for (const id of event.tool_call_ids) active.delete(id)
            break
        }
      }
      return { ...base, active_tools: [...active.values()] } satisfies RunProgressRecord
    },
    snapshot,
    Effect.catchTag("SqlError", (cause) =>
      Effect.fail(
        new RunQueryError({
          operation: "progress",
          message: "Could not read Run activity",
          cause
        })
      )
    )
  )

const WaitingEventSchema = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(["TOOL_CALL_WAITING", "TOOL_CALL_START", "TOOL_CALL_RESULT"]),
    tool_call_id: Schema.NonEmptyString
  }),
  Schema.Struct({
    type: Schema.Literal("model_response_reset"),
    tool_call_ids: Schema.Array(Schema.NonEmptyString)
  })
])

type WaitingEvent = (typeof WaitingEventSchema)["Type"]

const foldWaitingToolCalls = (events: ReadonlyArray<WaitingEvent>) => {
  const waiting = new Set<string>()
  for (const event of events) {
    switch (event.type) {
      case SERVER_EVENT_TYPE.toolCallWaiting:
        waiting.add(event.tool_call_id)
        break
      case SERVER_EVENT_TYPE.toolCallStart:
      case SERVER_EVENT_TYPE.toolCallResult:
        waiting.delete(event.tool_call_id)
        break
      case SERVER_EVENT_TYPE.modelResponseReset:
        for (const id of event.tool_call_ids) waiting.delete(id)
        break
    }
  }
  return [...waiting]
}

const makeWaitingToolCallsQuery = ({
  sql,
  get
}: {
  readonly sql: SqlClient.SqlClient
  readonly get: RunQueries["Service"]["get"]
}) =>
  Effect.fn("SqliteRunQueries.waitingToolCalls")(
    function* (runId: string) {
      const run = yield* get(runId)
      if (run === null || !isActiveRunStatus(run.status)) return []
      const rows = yield* sql<{ readonly data_json: string }>`
    SELECT CASE WHEN event_type = 'model_response_reset'
      THEN json_object('type', event_type, 'tool_call_ids', json_extract(data_json, '$.tool_call_ids'))
      ELSE json_object('type', event_type, 'tool_call_id', json_extract(data_json, '$.tool_call_id')) END AS data_json
    FROM ${journalRecordsSql(sql)}
    WHERE stream_id = ${run.sessionId}
      AND sequence >= COALESCE((
        SELECT sequence FROM ${journalRecordsSql(sql)}
        WHERE stream_id = ${run.sessionId}
          AND event_type = 'RUN_STARTED'
          AND ${journalRunIdSql(sql)} = ${run.runId}
        ORDER BY sequence DESC LIMIT 1
      ), 0)
      AND ${journalRunIdSql(sql)} = ${run.runId}
      AND event_type IN ('TOOL_CALL_WAITING', 'TOOL_CALL_START', 'TOOL_CALL_RESULT', 'model_response_reset')
    ORDER BY sequence ASC
  `
      const events: Array<WaitingEvent> = []
      for (const row of rows) {
        events.push(
          yield* decodeJson(WaitingEventSchema, row.data_json).pipe(
            Effect.mapError(
              (cause) =>
                new RunDataCorruptionError({ runId, message: "Run activity is corrupt", cause })
            )
          )
        )
      }
      return foldWaitingToolCalls(events)
    },
    Effect.catchTag("SqlError", (cause) =>
      Effect.fail(
        new RunQueryError({
          operation: "progress",
          message: "Could not read the Run's waiting calls",
          cause
        })
      )
    )
  )

const makeSessionRunQueries = (sql: SqlClient.SqlClient) => ({
  sessionId: Effect.fn("SqliteRunQueries.sessionId")(function* (runId: string) {
    const rows = yield* sql<{
      readonly session_id: string
    }>`SELECT session_id FROM chat_runs WHERE run_id = ${runId}`.pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            operation: "get",
            message: "Could not resolve the run's session",
            cause
          })
      )
    )
    return rows[0]?.session_id
  }),
  currentForSessions: Effect.fn("SqliteRunQueries.currentForSessions")(function* (
    sessionIds: ReadonlyArray<string>
  ) {
    if (sessionIds.length === 0) return new Map<string, SessionRunReference>()
    const rows = yield* sql<{
      readonly run_id: string
      readonly session_id: string
      readonly status: ChatRunRecord["status"]
      readonly ending_run_id: string | null
      readonly ending_status: ExecutionOutcomeKind | null
      readonly ending_detail: string | null
      readonly ending_occurred_at: string | null
    }>`WITH ranked AS (
      SELECT run.run_id, run.session_id, run.status, ROW_NUMBER() OVER (
        PARTITION BY session_id ORDER BY
          CASE WHEN status IN ${activeRunStatusList} THEN 0 ELSE 1 END,
          started_at DESC, run_id DESC
      ) AS position FROM chat_runs AS run WHERE session_id IN ${sql.in([...new Set(sessionIds)])}
    )
    SELECT run.run_id, run.session_id, run.status, ending.run_id AS ending_run_id, ending.status AS ending_status,
      ending.detail AS ending_detail, ending.occurred_at AS ending_occurred_at
    FROM ranked AS run
    LEFT JOIN run_endings AS ending ON ending.run_id = (
      SELECT decided.run_id FROM chat_runs AS ended
      JOIN run_endings AS decided ON decided.run_id = ended.run_id AND decided.decided = 1
      WHERE ended.session_id = run.session_id
      ORDER BY ended.started_at DESC, ended.run_id DESC LIMIT 1
    )
    WHERE run.position = 1`.pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            operation: "current_for_sessions",
            message: "Could not load current session runs",
            cause
          })
      )
    )
    const references = rows.map((row) => {
      const current = { runId: row.run_id, status: row.status }
      const latestEnding =
        row.ending_run_id === null || row.ending_status === null || row.ending_occurred_at === null
          ? undefined
          : {
              runId: row.ending_run_id,
              outcome: { kind: row.ending_status, detail: row.ending_detail },
              occurredAt: row.ending_occurred_at
            }
      return [row.session_id, { current, latestEnding }] as const
    })
    return new Map(references)
  }),
  ending: Effect.fn("SqliteRunQueries.ending")(function* (runId: string) {
    const rows = yield* sql<{
      readonly run_id: string
      readonly purpose: EndingRecord["purpose"]
      readonly status: ExecutionOutcomeKind
      readonly detail: string | null
      readonly text: string
      readonly place: string | null
      readonly place_kind: EndingRecord["placeKind"]
      readonly occurred_at: string
      readonly shown: number
    }>`SELECT run_id, purpose, status, detail, text, place, place_kind, occurred_at, shown
      FROM run_endings WHERE run_id = ${runId} AND decided = 1`.pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            operation: "ending",
            message: "Could not load the decided ending",
            cause
          })
      )
    )
    const row = rows[0]
    return row === undefined
      ? undefined
      : {
          runId: row.run_id,
          purpose: row.purpose,
          outcome: { kind: row.status, detail: row.detail, text: row.text },
          place: row.place,
          placeKind: row.place_kind,
          occurredAt: row.occurred_at,
          shown: row.shown === 1,
          decided: true
        }
  })
})

const readChatWork = Effect.fn("ChatWork.read")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const family = sql`WITH RECURSIVE ${sessionDescendants(sql, {
    name: "family",
    from: sql`SELECT ${sessionId} AS session_id
      UNION
      SELECT attempt.chat_session_id FROM automation_runs AS attempt
        JOIN scheduled_tasks AS task ON task.task_id = attempt.task_id
        WHERE task.thread_id = ${sessionId} AND ${userAutomationSql("task")}
          AND attempt.status = 'running' AND attempt.chat_session_id IS NOT NULL`,
    where: sql`child.session_type = 'agent'`
  })}`
  const sessions = yield* sql<{ readonly session_id: string }>`${family}
    SELECT session_id FROM family ORDER BY session_id`
  const runs = yield* sql<{ readonly run_id: string; readonly kind: ChatWorkRunKind }>`${family}
    SELECT run.run_id,
      CASE
        WHEN EXISTS (SELECT 1 FROM automation_runs AS attempt
          JOIN scheduled_tasks AS task ON task.task_id = attempt.task_id
          WHERE attempt.chat_run_id = run.run_id AND task.thread_id = ${sessionId}
            AND ${userAutomationSql("task")})
          THEN 'automation'
        WHEN run.session_id = ${sessionId} THEN 'reply'
        ELSE 'agent'
      END AS kind
    FROM chat_runs AS run
    WHERE run.session_id IN (SELECT session_id FROM family)
      AND run.status IN ${activeRunStatusList}
    ORDER BY run.started_at, run.run_id`
  const workflows = yield* sql<{ readonly script_ref: string }>`${family}
    SELECT script.script_ref FROM code_mode_scripts AS script
      JOIN sessions AS origin ON origin.public_ref = script.origin_session_ref
    WHERE origin.session_id IN (SELECT session_id FROM family) AND script.status = 'running'
    ORDER BY script.script_ref`
  return {
    sessionIds: sessions.map((row) => row.session_id),
    runs: runs.map((row) => ({ runId: row.run_id, kind: row.kind })),
    workflows: workflows.map((row) => row.script_ref)
  } satisfies ChatWork
})

export const runGoogleAccounts = Effect.fn("RunQueries.googleAccounts")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  service: GoogleServiceId
) {
  return yield* Effect.gen(function* () {
    const rows = yield* sql<{ readonly policy: string | null }>`
      SELECT json_extract(run.metadata_json, '$.run_policy') AS policy FROM chat_runs AS run
      WHERE run.run_id = ${runId} AND ${runMayActSql(sql, "run")}
    `
    if (!rows[0]?.policy) return []
    const policy = yield* decodeJson(RunPolicySchema, rows[0].policy)
    if (policy.google_accounts === null) return null
    return policy.google_accounts
      .filter((grant) => grant.service === service)
      .map((grant) => grant.account_id)
  }).pipe(
    Effect.mapError(
      (cause) =>
        new RunQueryError({
          operation: "google_accounts",
          message: "Could not validate Run account access",
          cause
        })
    )
  )
})

interface RunRow {
  readonly run_id: string
  readonly session_id: string
  readonly turn_id: string | null
  readonly status: string
  readonly stop_reason: string | null
  readonly started_at: string
  readonly updated_at: string
  readonly ended_at: string | null
  readonly last_seq: number | null
  readonly metadata_json: string
  readonly error_code: string | null
  readonly error_message: string | null
  readonly client_id: string | null
  readonly model_id: string | null
  readonly reasoning_effort: string | null
}

interface RunEventRow {
  readonly sequence: number
  readonly event_type: string
  readonly data_json: string
  readonly created_at: string
}

interface ActiveRunListRow {
  readonly total_retained: number
  readonly run_id: string | null
  readonly session_id: string | null
  readonly turn_id: string | null
  readonly status: string | null
  readonly started_at: string | null
  readonly updated_at: string | null
  readonly message_count: number | null
  readonly pending_injections: number | null
  readonly approvals_pending: number | null
}

const queryError = (
  operation: "get" | "latest_for_session" | "active" | "events",
  message: string,
  cause?: unknown
) =>
  new RunQueryError({
    operation,
    message,
    ...(cause === undefined ? {} : { cause })
  })

const corruption = (runId: string, message: string, cause?: unknown) =>
  new RunDataCorruptionError({
    runId,
    message,
    ...(cause === undefined ? {} : { cause })
  })

export const makeRunQueries = ({
  reader,
  writer
}: Pick<PersistenceDeps, "reader" | "writer">): RunQueries["Service"] => {
  const sql = reader
  const decode = Effect.fn("SqliteRunQueries.decode")(function* (row: RunRow) {
    if (row.turn_id === null || row.turn_id.length === 0) {
      return yield* corruption(row.run_id, "Run has no durable turn id")
    }
    const startedAt = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
      row.started_at
    ).pipe(Effect.mapError((cause) => corruption(row.run_id, "Run started_at is corrupt", cause)))
    const updatedAt = yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(
      row.updated_at
    ).pipe(Effect.mapError((cause) => corruption(row.run_id, "Run updated_at is corrupt", cause)))
    const endedAt = yield* Schema.decodeUnknownEffect(Schema.NullOr(Schema.DateTimeUtcFromString))(
      row.ended_at
    ).pipe(Effect.mapError((cause) => corruption(row.run_id, "Run ended_at is corrupt", cause)))
    const metadata = yield* decodeJson(JsonObjectSchema, row.metadata_json).pipe(
      Effect.mapError((cause) => corruption(row.run_id, "Run metadata is corrupt", cause))
    )
    return yield* Schema.decodeUnknownEffect(ChatRunRecordSchema)({
      runId: row.run_id,
      sessionId: row.session_id,
      turnId: row.turn_id,
      status: row.status,
      stopReason: row.stop_reason,
      startedAt,
      updatedAt,
      endedAt,
      lastSequence: row.last_seq,
      metadata,
      errorCode: row.error_code,
      errorMessage: row.error_message,
      clientId: row.client_id,
      modelId: row.model_id,
      reasoningEffort: row.reasoning_effort
    }).pipe(Effect.mapError((cause) => corruption(row.run_id, "Run row is corrupt", cause)))
  })

  const get = Effect.fn("SqliteRunQueries.get")(function* (runId: string) {
    const rows = yield* sql<RunRow>`
      SELECT run_id, session_id,
             json_extract(metadata_json, '$.turn_id') AS turn_id,
             status, stop_reason, started_at, updated_at,
             ended_at, last_seq, metadata_json, error_code, error_message, client_id,
             model_id, reasoning_effort
      FROM chat_runs
      WHERE run_id = ${runId}
      LIMIT 1
    `.pipe(Effect.mapError((cause) => queryError("get", "Could not load run", cause)))
    const [row] = rows
    return row === undefined ? null : yield* decode(row)
  })

  const turnsOfRuns = Effect.fn("SqliteRunQueries.turnsOfRuns")(function* (
    runIds: ReadonlyArray<string>
  ) {
    if (runIds.length === 0) return new Map<string, string>()
    const rows = yield* sql<{
      readonly origin: string
      readonly depth: number
      readonly turn_id: string | null
      readonly parent_run_id: string | null
    }>`
      WITH RECURSIVE ${runAncestors(sql, {
        name: "chain",
        from: sql`SELECT run_id FROM chat_runs WHERE run_id IN ${sql.in([...new Set(runIds)])}`,
        depth: { max: 16 },
        root: true
      })}
      SELECT chain.root_run_id AS origin, chain.depth,
             json_extract(run.metadata_json, '$.turn_id') AS turn_id,
             agent.parent_run_id
      FROM chain
      JOIN chat_runs AS run ON run.run_id = chain.run_id
      JOIN sessions AS agent ON agent.session_id = run.session_id
    `.pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            operation: "output_turns",
            message: "Could not resolve the turns of runs",
            cause
          })
      )
    )
    const top = new Map<string, (typeof rows)[number]>()
    for (const row of rows) {
      const known = top.get(row.origin)
      if (known === undefined || row.depth > known.depth) top.set(row.origin, row)
    }
    return new Map(
      [...top].flatMap(([runId, row]) =>
        row.turn_id === null || row.parent_run_id !== null ? [] : [[runId, row.turn_id] as const]
      )
    )
  })

  const latestForSession = Effect.fn("SqliteRunQueries.latestForSession")(function* (
    sessionId: string
  ) {
    const rows = yield* sql<RunRow>`
      SELECT run_id, session_id,
             json_extract(metadata_json, '$.turn_id') AS turn_id,
             status, stop_reason, started_at, updated_at,
             ended_at, last_seq, metadata_json, error_code, error_message, client_id,
             model_id, reasoning_effort
      FROM chat_runs
      WHERE session_id = ${sessionId}
      ORDER BY updated_at DESC, started_at DESC, run_id DESC
      LIMIT 1
    `.pipe(
      Effect.mapError((cause) =>
        queryError("latest_for_session", "Could not load latest session run", cause)
      )
    )
    const [row] = rows
    return row === undefined ? null : yield* decode(row)
  })

  const activeSnapshot = Effect.fn("SqliteRunQueries.activeSnapshot")(function* (runId?: string) {
    const rows = yield* sql<ActiveRunListRow>`
      WITH active_runs AS (
        SELECT r.run_id, r.session_id,
               json_extract(r.metadata_json, '$.turn_id') AS turn_id,
               r.status, r.started_at, r.updated_at,
               s.active_message_count AS message_count,
               (
                 SELECT COUNT(*)
                 FROM chat_idempotency_keys AS injection
                 WHERE injection.run_id = r.run_id AND injection.status = 'queued'
               ) AS pending_injections,
               (
                 SELECT COUNT(*)
                 FROM pending_approvals AS approval
                 WHERE approval.run_id = r.run_id AND approval.delivery_mode = 'pause'
                   AND approval.status = 'pending'
               ) AS approvals_pending
        FROM chat_runs AS r
        LEFT JOIN sessions AS s ON s.session_id = r.session_id
        WHERE r.status IN ${activeRunStatusList}
          ${runId === undefined ? sql`` : sql`AND r.run_id = ${runId}`}
      )
      SELECT totals.total_retained, active_runs.*
      FROM (${
        runId === undefined
          ? sql`SELECT COALESCE((SELECT rows FROM row_counts WHERE name = 'chat_runs'), 0) AS total_retained`
          : sql`SELECT COUNT(*) AS total_retained FROM chat_runs WHERE run_id = ${runId}`
      }) AS totals
      LEFT JOIN active_runs ON TRUE
      ORDER BY active_runs.started_at ASC, active_runs.run_id ASC
    `.pipe(Effect.mapError((cause) => queryError("active", "Could not list active runs", cause)))
    const totalRetained = yield* Schema.decodeUnknownEffect(Schema.Natural)(
      rows[0]?.total_retained
    ).pipe(Effect.mapError((cause) => queryError("active", "Run count is corrupt", cause)))
    const runs: Array<ActiveRunSnapshot> = []
    for (const row of rows) {
      const runId = row.run_id
      if (runId === null) continue
      if (row.turn_id === null || row.turn_id.length === 0) {
        return yield* corruption(runId, "Active run has no durable turn id")
      }
      runs.push(
        yield* Schema.decodeUnknownEffect(ActiveRunSnapshotSchema)({
          runId,
          sessionId: row.session_id,
          turnId: row.turn_id,
          status: row.status,
          startedAt: row.started_at,
          updatedAt: row.updated_at,
          messageCount: row.message_count,
          pendingInjections: row.pending_injections,
          approvalsPending: row.approvals_pending
        }).pipe(Effect.mapError((cause) => corruption(runId, "Active run row is corrupt", cause)))
      )
    }
    return { totalRetained, runs }
  })

  const list = Effect.fn("SqliteRunQueries.list")(function* (input: RunListInput) {
    const failed = (cause: unknown) => queryError("active", "Could not list runs", cause)
    const after = input.after ?? { startedAt: "", runId: "" }
    const rows = yield* sql<{
      readonly run_id: string
      readonly session_id: string
      readonly status: string
      readonly active: number
      readonly started_at: string
    }>`
      SELECT run_id, session_id, status, started_at,
             status IN ${activeRunStatusList} AS active
      FROM chat_runs
      WHERE (started_at, run_id) > (${after.startedAt}, ${after.runId})
        AND ${input.sessionId === undefined ? sql`1` : sql`session_id = ${input.sessionId}`}
        AND ${input.activeOnly ? sql`status IN ${activeRunStatusList}` : sql`1`}
      ORDER BY started_at ASC, run_id ASC
      LIMIT ${input.limit + 1}
    `.pipe(Effect.mapError(failed))
    const going = yield* sql<{ readonly going: number }>`
      SELECT 1 AS going FROM chat_runs WHERE status IN ${activeRunStatusList} LIMIT 1
    `.pipe(Effect.mapError(failed))
    const deliveries = yield* sql<{ readonly pending: number }>`
      SELECT COUNT(*) AS pending FROM automation_deliveries WHERE status = 'pending'
    `.pipe(Effect.mapError(failed))
    const scripts = yield* sql<{ readonly running: number }>`
      SELECT COUNT(*) AS running FROM code_mode_scripts WHERE status = 'running'
    `.pipe(Effect.mapError(failed))
    return {
      runs: rows.slice(0, input.limit).map((row) => ({
        runId: row.run_id,
        sessionId: row.session_id,
        status: row.status,
        active: row.active === 1,
        startedAt: row.started_at
      })),
      more: rows.length > input.limit,
      anyActive: going.length > 0,
      pendingDeliveries: deliveries[0]?.pending ?? 0,
      runningScripts: scripts[0]?.running ?? 0
    }
  })

  const events = Effect.fn("SqliteRunQueries.events")(
    function* (input: RunEventPageInput) {
      const run = yield* get(input.runId)
      if (run === null) return null
      const traceRemovedAt = yield* Schema.decodeUnknownEffect(
        Schema.NullOr(Schema.DateTimeUtcFromString)
      )(run.metadata.trace_removed_at ?? null).pipe(
        Effect.mapError((cause) =>
          corruption(run.runId, "Run trace removal timestamp is corrupt", cause)
        )
      )
      const rows = yield* sql<RunEventRow>`
      SELECT sequence, event_type, data_json, created_at
      FROM ${journalRecordsSql(sql)}
      WHERE stream_id = ${run.sessionId}
        AND sequence > ${input.afterSequence}
        AND ${journalRunIdSql(sql)} = ${run.runId}
      ORDER BY sequence ASC
      LIMIT ${input.limit + 1}
    `.pipe(Effect.mapError((cause) => queryError("events", "Could not load Run events", cause)))
      const visible = rows.slice(0, input.limit)
      const decoded = yield* Effect.forEach(
        visible,
        Effect.fn("SqliteRunQueries.decoded.row")(function* (row) {
          const event = yield* decodeJson(Schema.Json, row.data_json).pipe(
            Effect.flatMap((data) => decodeStoredChatEvent(data, run.sessionId)),
            Effect.mapError((cause) => corruption(run.runId, "Run event payload is corrupt", cause))
          )
          if (event.type !== row.event_type) {
            return yield* corruption(run.runId, "Run event type does not match its payload")
          }
          yield* Schema.decodeUnknownEffect(Schema.DateTimeUtcFromString)(row.created_at).pipe(
            Effect.mapError((cause) =>
              corruption(run.runId, "Run event timestamp is corrupt", cause)
            )
          )
          return {
            sequence: row.sequence,
            createdAt: row.created_at,
            event
          }
        })
      )
      return {
        runId: run.runId,
        sessionId: run.sessionId,
        traceRemovedAt: traceRemovedAt === null ? null : DateTime.formatIso(traceRemovedAt),
        events: decoded,
        nextAfterSequence: decoded.at(-1)?.sequence ?? input.afterSequence,
        hasMore: rows.length > input.limit
      } satisfies RunEventPageRecord
    },
    writer.snapshot,
    Effect.catchTag("SqlError", (cause) =>
      Effect.fail(queryError("events", "Could not read Run events and retention together", cause))
    )
  )

  const planLimitPauses = Effect.fn("SqliteRunQueries.planLimitPauses")(function* () {
    const rows = yield* sql<{
      readonly run_id: string
      readonly session_id: string
      readonly reason: string
      readonly until: string
      readonly automation_id: string | null
    }>`
      SELECT run_id, session_id,
             json_extract(metadata_json, '$.quota_pause.reason') AS reason,
             ${quotaPauseUntil(sql, sql`metadata_json`)} AS until,
             json_extract(metadata_json, '$.automation.task_id') AS automation_id
      FROM chat_runs
      WHERE ${parkedOnQuota(sql, sql`status`, sql`metadata_json`)}
      ORDER BY until, run_id
      LIMIT 200`.pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            reason: "storage",
            operation: "plan_limit_pauses",
            message: "Could not list runs paused on a plan limit",
            cause
          })
      )
    )
    return rows.map((row) => ({
      runId: row.run_id,
      sessionId: row.session_id,
      reason: row.reason,
      until: row.until,
      automationId: row.automation_id
    }))
  })

  const authority = (runId: string) =>
    readRunAuthority(sql, runId).pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            reason: "storage",
            operation: "get",
            message: "Could not read the Run's authority",
            cause
          })
      )
    )

  const memoryContext = (runId: string) =>
    readMemoryContext(sql, runId).pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            reason: "storage",
            operation: "get",
            message: "Could not read what the Run was sent from Memory",
            cause
          })
      )
    )

  const liveness = (runId: string) =>
    readRunLiveness(sql, runId).pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            reason: "storage",
            operation: "get",
            message: "Could not read whether the Run may still act",
            cause
          })
      )
    )

  const cause = (runId: string) =>
    readCause(sql, runId).pipe(
      Effect.mapError(
        (failure) =>
          new RunQueryError({
            reason: "storage",
            operation: "get",
            message: "Could not read what caused the Run",
            cause: failure
          })
      )
    )

  const chatWork = (sessionId: string) =>
    readChatWork(sql, sessionId).pipe(
      Effect.mapError(
        (cause) =>
          new RunQueryError({
            reason: "storage",
            operation: "chat_work",
            message: "Could not read what the chat has running",
            cause
          })
      )
    )

  return RunQueries.of({
    planLimitPauses,
    chatWork,
    authority,
    memoryContext,
    liveness,
    cause,
    progress: makeRunProgressQuery({ sql, get, snapshot: writer.snapshot }),
    waitingToolCalls: makeWaitingToolCallsQuery({ sql, get }),
    googleAccounts: (runId, service) => runGoogleAccounts(sql, runId, service),
    get,
    turnsOfRuns,
    latestForSession,
    ...makeSessionRunQueries(sql),
    listActive: () => activeSnapshot(),
    list,
    active: (runId) => activeSnapshot(runId).pipe(Effect.map((snapshot) => snapshot.runs[0])),
    events
  })
}
