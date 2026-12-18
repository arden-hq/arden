import { inArdenWords } from "../restart-notice.js"
import type { GoogleServiceId } from "@arden-hq/protocol/google"
import type { SqlClient, SqlError } from "effect/unstable/sql"
import { DateTime, Effect, Schema } from "effect"
import { SERVER_EVENT_TYPE } from "@arden-hq/protocol"
import { isActiveRunStatus, TOOL_TITLE } from "@arden-hq/protocol/runs"
import { journalRecordsSql } from "@arden-hq/journal/effect"

import type { EndingRecord } from "../runs/ending.js"
import type { ExecutionOutcomeKind } from "../runs/outcome-verdict.js"
import type { PersistenceDeps } from "./deps.js"
import { JsonObjectSchema } from "../json.js"
import { RunPolicySchema } from "../../execution/policy.js"
import { activeRunStatusList } from "./status-sets.js"
import { decodeJson } from "./json.js"
import { decodeStoredChatEventOrUpgradeWhilePending } from "./backfills/stored-read-forms.js"
import { journalRunIdSql } from "./journal-retention.js"
import { parkedOnQuota, quotaPauseUntil } from "./run-wait.js"
import { readCause } from "./run-cause.js"
import { readMemoryContext, readRunAuthority, wakeAuthority } from "./run-authority.js"
import { readRunLiveness, runMayActSql, runLivenessSql } from "./run-liveness.js"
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

const queryError = (operation: RunQueryError["operation"], message: string, cause?: unknown) =>
  new RunQueryError({ operation, message, ...(cause === undefined ? {} : { cause }) })

const mapQ = (operation: RunQueryError["operation"], message: string) => (cause: unknown) =>
  queryError(operation, message, cause)

const mapSql =
  (operation: RunQueryError["operation"], message: string) =>
  <A, E, R>(effect: Effect.Effect<A, E | SqlError.SqlError, R>) =>
    effect.pipe(
      Effect.catchTag("SqlError", (cause) => Effect.fail(queryError(operation, message, cause)))
    )

const corrupt = (runId: string, message: string, cause?: unknown) =>
  new RunDataCorruptionError({ runId, message, ...(cause === undefined ? {} : { cause }) })

const mapC = (runId: string, message: string) => (cause: unknown) => corrupt(runId, message, cause)

const runStartSeqSql = (
  sql: SqlClient.SqlClient,
  run: Pick<ChatRunRecord, "sessionId" | "runId">,
  throughSequence?: number
) => sql`COALESCE((
  SELECT sequence FROM ${journalRecordsSql(sql)}
  WHERE stream_id = ${run.sessionId}
    ${throughSequence === undefined ? sql`` : sql`AND sequence <= ${throughSequence}`}
    AND event_type = 'RUN_STARTED' AND ${journalRunIdSql(sql)} = ${run.runId}
  ORDER BY sequence DESC LIMIT 1
), 0)`

const readChatWork = Effect.fn("ChatWork.read")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string
) {
  const family = sql`WITH RECURSIVE ${sessionDescendants(sql, {
    name: "family",
    from: sql`SELECT ${sessionId} AS session_id
      UNION SELECT attempt.chat_session_id FROM automation_runs AS attempt
        JOIN scheduled_tasks AS task ON task.task_id = attempt.task_id
        WHERE task.thread_id = ${sessionId} AND ${userAutomationSql("task")}
          AND attempt.status = 'running' AND attempt.chat_session_id IS NOT NULL`,
    where: sql`child.session_type = 'agent'`
  })}`
  const sessions = yield* sql<{ readonly session_id: string }>`
    ${family} SELECT session_id FROM family ORDER BY session_id`
  const runs = yield* sql<{ readonly run_id: string; readonly kind: ChatWorkRunKind }>`
    ${family} SELECT run.run_id,
      CASE
        WHEN EXISTS (SELECT 1 FROM automation_runs AS attempt
          JOIN scheduled_tasks AS task ON task.task_id = attempt.task_id
          WHERE attempt.chat_run_id = run.run_id AND task.thread_id = ${sessionId}
            AND ${userAutomationSql("task")}) THEN 'automation'
        WHEN run.session_id = ${sessionId} THEN 'reply' ELSE 'agent'
      END AS kind
    FROM chat_runs AS run
    WHERE run.session_id IN (SELECT session_id FROM family) AND run.status IN ${activeRunStatusList}
    ORDER BY run.started_at, run.run_id`
  const workflows = yield* sql<{ readonly script_ref: string }>`
    ${family} SELECT script.script_ref FROM code_mode_scripts AS script
      JOIN sessions AS origin ON origin.public_ref = script.origin_session_ref
    WHERE origin.session_id IN (SELECT session_id FROM family) AND script.status = 'running'
    ORDER BY script.script_ref`
  return {
    sessionIds: sessions.map((r) => r.session_id),
    runs: runs.map((r) => ({ runId: r.run_id, kind: r.kind })),
    workflows: workflows.map((r) => r.script_ref)
  } satisfies ChatWork
})

export const runGoogleAccounts = Effect.fn("RunQueries.googleAccounts")(
  function* (
    sql: SqlClient.SqlClient,
    runId: string,
    service: GoogleServiceId,
    mailDispatchId?: string
  ) {
    const live =
      mailDispatchId === undefined || service !== "gmail"
        ? runMayActSql(sql, "run")
        : sql`(run.status IN ${activeRunStatusList} OR run.status = 'completed')
          AND ${runLivenessSql(sql, "run")} != 'revoked' AND EXISTS (
        SELECT 1 FROM mail_compositions AS draft JOIN tool_calls AS dispatch
          ON dispatch.run_id=draft.run_id AND dispatch.tool_call_id=draft.dispatch_id
            AND dispatch.tool_name=draft.dispatch_tool AND dispatch.status='running'
        WHERE draft.run_id=run.run_id AND draft.session_id=run.session_id
          AND draft.state IN ('saving','sending') AND draft.dispatch_id=${mailDispatchId}
      )`
    const [row] = yield* sql<{ readonly policy: string | null }>`
      SELECT json_extract(run.metadata_json, '$.run_policy') AS policy FROM chat_runs AS run
      WHERE run.run_id = ${runId} AND ${live}`
    if (!row?.policy) return []
    const policy = yield* decodeJson(RunPolicySchema, row.policy)
    return policy.google_accounts === null
      ? null
      : policy.google_accounts.filter((g) => g.service === service).map((g) => g.account_id)
  },
  Effect.mapError(mapQ("google_accounts", "Could not validate Run account access"))
)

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

const selectRunColumns = (sql: SqlClient.SqlClient) => sql`
  SELECT run_id, session_id, json_extract(metadata_json, '$.turn_id') AS turn_id,
         status, stop_reason, started_at, updated_at, ended_at, last_seq, metadata_json,
         error_code, error_message, client_id, model_id, reasoning_effort
  FROM chat_runs`

const DateTimeSchema = Schema.DateTimeUtcFromString
const NullDateTimeSchema = Schema.NullOr(DateTimeSchema)

export const makeRunQueries = ({
  reader: sql,
  writer
}: Pick<PersistenceDeps, "reader" | "writer">): RunQueries["Service"] => {
  const decode = Effect.fn("SqliteRunQueries.decode")(function* (row: RunRow) {
    if (!row.turn_id) return yield* corrupt(row.run_id, "Run has no durable turn id")
    const dec = <S extends Schema.Top>(schema: S, value: unknown, msg: string) =>
      Schema.decodeUnknownEffect(schema)(value).pipe(Effect.mapError(mapC(row.run_id, msg)))
    return yield* dec(
      ChatRunRecordSchema,
      {
        runId: row.run_id,
        sessionId: row.session_id,
        turnId: row.turn_id,
        status: row.status,
        stopReason: row.stop_reason,
        startedAt: yield* dec(DateTimeSchema, row.started_at, "Run started_at is corrupt"),
        updatedAt: yield* dec(DateTimeSchema, row.updated_at, "Run updated_at is corrupt"),
        endedAt: yield* dec(NullDateTimeSchema, row.ended_at, "Run ended_at is corrupt"),
        lastSequence: row.last_seq,
        metadata: yield* decodeJson(JsonObjectSchema, row.metadata_json).pipe(
          Effect.mapError(mapC(row.run_id, "Run metadata is corrupt"))
        ),
        errorCode: row.error_code,
        errorMessage: inArdenWords(row.error_message),
        clientId: row.client_id,
        modelId: row.model_id,
        reasoningEffort: row.reasoning_effort
      },
      "Run row is corrupt"
    )
  })

  const get = Effect.fn("SqliteRunQueries.get")(function* (runId: string) {
    const [row] = yield* sql<RunRow>`${selectRunColumns(sql)} WHERE run_id = ${runId} LIMIT 1`.pipe(
      Effect.mapError(mapQ("get", "Could not load run"))
    )
    return row === undefined ? null : yield* decode(row)
  })

  const latestForSession = Effect.fn("SqliteRunQueries.latestForSession")(function* (
    sessionId: string
  ) {
    const [row] = yield* sql<RunRow>`
      ${selectRunColumns(sql)} WHERE session_id = ${sessionId}
      ORDER BY updated_at DESC, started_at DESC, run_id DESC LIMIT 1`.pipe(
      Effect.mapError(mapQ("latest_for_session", "Could not load latest session run"))
    )
    return row === undefined ? null : yield* decode(row)
  })

  const progress = Effect.fn("SqliteRunQueries.progress")(
    function* (runId: string) {
      const run = yield* get(runId)
      if (run === null) return null
      const checkpoint = run.lastSequence ?? 0
      const [newest] = yield* sql<{ readonly sequence: number }>`
        SELECT sequence FROM ${journalRecordsSql(sql)}
        WHERE stream_id = ${run.sessionId} AND sequence > ${checkpoint}
          AND ${journalRunIdSql(sql)} = ${run.runId}
        ORDER BY sequence DESC LIMIT 1`
      const base = {
        run_id: run.runId,
        session_id: run.sessionId,
        status: run.status,
        started_at: DateTime.formatIso(run.startedAt),
        through_sequence: Math.max(newest?.sequence ?? 0, checkpoint),
        trace_removed: run.metadata.trace_removed_at != null
      }
      if (base.trace_removed || !isActiveRunStatus(run.status))
        return { ...base, active_tools: [] } satisfies RunProgressRecord
      const rows = yield* sql<{ readonly data_json: string }>`
        SELECT CASE WHEN event_type = 'model_response_reset'
          THEN json_object('type', event_type, 'tool_call_ids', json_extract(data_json, '$.tool_call_ids'))
          ELSE json_object('type', event_type, 'tool_call_id', json_extract(data_json, '$.tool_call_id'),
            'title', COALESCE(json_extract(data_json, '$.title.text'), json_extract(data_json, '$.display_title'))) END AS data_json
        FROM ${journalRecordsSql(sql)}
        WHERE stream_id = ${run.sessionId} AND sequence <= ${base.through_sequence}
          AND sequence >= ${runStartSeqSql(sql, run, base.through_sequence)}
          AND ${journalRunIdSql(sql)} = ${run.runId}
          AND event_type IN ('TOOL_CALL_START', 'TOOL_CALL_END', 'TOOL_CALL_RESULT', 'model_response_reset')
        ORDER BY sequence ASC`
      const active = new Map<string, RunProgressRecord["active_tools"][number]>()
      for (const row of rows) {
        const event = yield* decodeJson(ActivityEventSchema, row.data_json).pipe(
          Effect.mapError(mapC(runId, "Run activity is corrupt"))
        )
        if (event.type === SERVER_EVENT_TYPE.toolCallStart) {
          active.set(event.tool_call_id, {
            tool_call_id: event.tool_call_id,
            title:
              event.title === null
                ? { kind: TOOL_TITLE.untitled }
                : { kind: TOOL_TITLE.titled, title: event.title }
          })
        } else if (event.type === SERVER_EVENT_TYPE.modelResponseReset) {
          for (const id of event.tool_call_ids) active.delete(id)
        } else {
          active.delete(event.tool_call_id)
        }
      }
      return { ...base, active_tools: [...active.values()] } satisfies RunProgressRecord
    },
    writer.snapshot,
    mapSql("progress", "Could not read Run activity")
  )

  const waitingToolCalls = Effect.fn("SqliteRunQueries.waitingToolCalls")(
    function* (runId: string) {
      const run = yield* get(runId)
      if (run === null || !isActiveRunStatus(run.status)) return []
      const rows = yield* sql<{ readonly data_json: string }>`
        SELECT CASE WHEN event_type = 'model_response_reset'
          THEN json_object('type', event_type, 'tool_call_ids', json_extract(data_json, '$.tool_call_ids'))
          ELSE json_object('type', event_type, 'tool_call_id', json_extract(data_json, '$.tool_call_id')) END AS data_json
        FROM ${journalRecordsSql(sql)}
        WHERE stream_id = ${run.sessionId} AND sequence >= ${runStartSeqSql(sql, run)}
          AND ${journalRunIdSql(sql)} = ${run.runId}
          AND event_type IN ('TOOL_CALL_WAITING', 'TOOL_CALL_START', 'TOOL_CALL_RESULT', 'model_response_reset')
        ORDER BY sequence ASC`
      const waiting = new Set<string>()
      for (const row of rows) {
        const event = yield* decodeJson(WaitingEventSchema, row.data_json).pipe(
          Effect.mapError(mapC(runId, "Run activity is corrupt"))
        )
        if (event.type === SERVER_EVENT_TYPE.toolCallWaiting) waiting.add(event.tool_call_id)
        else if (event.type === SERVER_EVENT_TYPE.modelResponseReset)
          for (const id of event.tool_call_ids) waiting.delete(id)
        else waiting.delete(event.tool_call_id)
      }
      return [...waiting]
    },
    mapSql("progress", "Could not read the Run's waiting calls")
  )

  const activeSnapshot = Effect.fn("SqliteRunQueries.activeSnapshot")(function* (runId?: string) {
    const rows = yield* sql<ActiveRunListRow>`
      WITH active_runs AS (
        SELECT r.run_id, r.session_id, json_extract(r.metadata_json, '$.turn_id') AS turn_id,
               r.status, r.started_at, r.updated_at, s.active_message_count AS message_count,
               (SELECT COUNT(*) FROM chat_idempotency_keys AS injection
                WHERE injection.run_id = r.run_id AND injection.status = 'queued') AS pending_injections,
               (SELECT COUNT(*) FROM pending_approvals AS approval
                WHERE approval.run_id = r.run_id AND approval.delivery_mode = 'pause'
                  AND approval.status = 'pending') AS approvals_pending
        FROM chat_runs AS r LEFT JOIN sessions AS s ON s.session_id = r.session_id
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
      ORDER BY active_runs.started_at ASC, active_runs.run_id ASC`.pipe(
      Effect.mapError(mapQ("active", "Could not list active runs"))
    )
    const totalRetained = yield* Schema.decodeUnknownEffect(Schema.Natural)(
      rows[0]?.total_retained
    ).pipe(Effect.mapError(mapQ("active", "Run count is corrupt")))
    const runs: Array<ActiveRunSnapshot> = []
    for (const row of rows) {
      if (row.run_id === null) continue
      if (!row.turn_id) return yield* corrupt(row.run_id, "Active run has no durable turn id")
      runs.push(
        yield* Schema.decodeUnknownEffect(ActiveRunSnapshotSchema)({
          runId: row.run_id,
          sessionId: row.session_id,
          turnId: row.turn_id,
          status: row.status,
          startedAt: row.started_at,
          updatedAt: row.updated_at,
          messageCount: row.message_count,
          pendingInjections: row.pending_injections,
          approvalsPending: row.approvals_pending
        }).pipe(Effect.mapError(mapC(row.run_id, "Active run row is corrupt")))
      )
    }
    return { totalRetained, runs }
  })

  const events = Effect.fn("SqliteRunQueries.events")(
    function* (input: RunEventPageInput) {
      const run = yield* get(input.runId)
      if (run === null) return null
      const traceRemovedAt = yield* Schema.decodeUnknownEffect(NullDateTimeSchema)(
        run.metadata.trace_removed_at ?? null
      ).pipe(Effect.mapError(mapC(run.runId, "Run trace removal timestamp is corrupt")))
      const rows = yield* sql<{
        readonly sequence: number
        readonly event_type: string
        readonly data_json: string
        readonly created_at: string
      }>`SELECT sequence, event_type, data_json, created_at FROM ${journalRecordsSql(sql)}
        WHERE stream_id = ${run.sessionId} AND sequence > ${input.afterSequence}
          AND ${journalRunIdSql(sql)} = ${run.runId}
        ORDER BY sequence ASC LIMIT ${input.limit + 1}`.pipe(
        Effect.mapError(mapQ("events", "Could not load Run events"))
      )
      const decoded = yield* Effect.forEach(
        rows.slice(0, input.limit),
        Effect.fn("SqliteRunQueries.decoded.row")(function* (row) {
          const event = yield* decodeJson(Schema.Json, row.data_json).pipe(
            Effect.flatMap((data) =>
              decodeStoredChatEventOrUpgradeWhilePending(sql, data, run.sessionId)
            ),
            Effect.mapError(mapC(run.runId, "Run event payload is corrupt"))
          )
          if (event.type !== row.event_type)
            return yield* corrupt(run.runId, "Run event type does not match its payload")
          yield* Schema.decodeUnknownEffect(DateTimeSchema)(row.created_at).pipe(
            Effect.mapError(mapC(run.runId, "Run event timestamp is corrupt"))
          )
          return { sequence: row.sequence, createdAt: row.created_at, event }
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
    mapSql("events", "Could not read Run events and retention together")
  )

  return RunQueries.of({
    get,
    latestForSession,
    progress,
    waitingToolCalls,
    events,
    googleAccounts: (runId, service, mailDispatchId) =>
      runGoogleAccounts(sql, runId, service, mailDispatchId),
    listActive: () => activeSnapshot(),
    active: (runId) => activeSnapshot(runId).pipe(Effect.map((s) => s.runs[0])),
    chatWork: (id) =>
      readChatWork(sql, id).pipe(
        Effect.mapError(mapQ("chat_work", "Could not read what the chat has running"))
      ),
    authority: (id) =>
      readRunAuthority(sql, id).pipe(
        Effect.mapError(mapQ("get", "Could not read the Run's authority"))
      ),
    wakeAuthority: (id) =>
      wakeAuthority(sql, id).pipe(
        Effect.mapError(mapQ("get", "Could not read the Run's current authority"))
      ),
    memoryContext: (id) =>
      readMemoryContext(sql, id).pipe(
        Effect.mapError(mapQ("get", "Could not read what the Run was sent from Memory"))
      ),
    liveness: (id) =>
      readRunLiveness(sql, id).pipe(
        Effect.mapError(mapQ("get", "Could not read whether the Run may still act"))
      ),
    cause: (id) =>
      readCause(sql, id).pipe(Effect.mapError(mapQ("get", "Could not read what caused the Run"))),
    sessionId: (runId) =>
      sql<{
        readonly session_id: string
      }>`SELECT session_id FROM chat_runs WHERE run_id = ${runId}`.pipe(
        Effect.map((rows) => rows[0]?.session_id),
        Effect.mapError(mapQ("get", "Could not resolve the run's session"))
      ),
    currentForSessions: Effect.fn("SqliteRunQueries.currentForSessions")(
      function* (sessionIds: ReadonlyArray<string>) {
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
        SELECT run.run_id, run.session_id, run.status, ending.run_id AS ending_run_id,
          ending.status AS ending_status, ending.detail AS ending_detail,
          ending.occurred_at AS ending_occurred_at
        FROM ranked AS run
        LEFT JOIN run_endings AS ending ON ending.run_id = (
          SELECT decided.run_id FROM chat_runs AS ended
          JOIN run_endings AS decided ON decided.run_id = ended.run_id AND decided.decided = 1
          WHERE ended.session_id = run.session_id
          ORDER BY ended.started_at DESC, ended.run_id DESC LIMIT 1
        ) WHERE run.position = 1`
        return new Map(
          rows.map((r) => [
            r.session_id,
            {
              current: { runId: r.run_id, status: r.status },
              latestEnding:
                r.ending_run_id === null ||
                r.ending_status === null ||
                r.ending_occurred_at === null
                  ? undefined
                  : {
                      runId: r.ending_run_id,
                      outcome: { kind: r.ending_status, detail: r.ending_detail },
                      occurredAt: r.ending_occurred_at
                    }
            }
          ])
        )
      },
      Effect.mapError(mapQ("current_for_sessions", "Could not load current session runs"))
    ),
    ending: Effect.fn("SqliteRunQueries.ending")(
      function* (runId: string) {
        const [r] = yield* sql<{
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
          FROM run_endings WHERE run_id = ${runId} AND decided = 1`
        return r === undefined
          ? undefined
          : {
              runId: r.run_id,
              purpose: r.purpose,
              outcome: { kind: r.status, detail: r.detail, text: r.text },
              place: r.place,
              placeKind: r.place_kind,
              occurredAt: r.occurred_at,
              shown: r.shown === 1,
              decided: true
            }
      },
      Effect.mapError(mapQ("ending", "Could not load the decided ending"))
    ),
    turnsOfRuns: Effect.fn("SqliteRunQueries.turnsOfRuns")(
      function* (runIds: ReadonlyArray<string>) {
        if (runIds.length === 0) return new Map<string, string>()
        const rows = yield* sql<{
          readonly origin: string
          readonly depth: number
          readonly turn_id: string | null
          readonly parent_run_id: string | null
        }>`WITH RECURSIVE ${runAncestors(sql, {
          name: "chain",
          from: sql`SELECT run_id FROM chat_runs WHERE run_id IN ${sql.in([...new Set(runIds)])}`,
          depth: { max: 16 },
          root: true
        })}
        SELECT chain.root_run_id AS origin, chain.depth,
               json_extract(run.metadata_json, '$.turn_id') AS turn_id, agent.parent_run_id
        FROM chain JOIN chat_runs AS run ON run.run_id = chain.run_id
        JOIN sessions AS agent ON agent.session_id = run.session_id`
        const top = new Map<string, (typeof rows)[number]>()
        for (const r of rows) {
          const known = top.get(r.origin)
          if (known === undefined || r.depth > known.depth) top.set(r.origin, r)
        }
        return new Map(
          [...top].flatMap(([id, r]) =>
            r.turn_id === null || r.parent_run_id !== null ? [] : [[id, r.turn_id] as const]
          )
        )
      },
      Effect.mapError(mapQ("output_turns", "Could not resolve the turns of runs"))
    ),
    list: Effect.fn("SqliteRunQueries.list")(
      function* (input: RunListInput) {
        const after = input.after ?? { startedAt: "", runId: "" }
        const rows = yield* sql<{
          readonly run_id: string
          readonly session_id: string
          readonly status: string
          readonly active: number
          readonly started_at: string
        }>`SELECT run_id, session_id, status, started_at, status IN ${activeRunStatusList} AS active
          FROM chat_runs
          WHERE (started_at, run_id) > (${after.startedAt}, ${after.runId})
            AND ${input.sessionId === undefined ? sql`1` : sql`session_id = ${input.sessionId}`}
            AND ${input.activeOnly ? sql`status IN ${activeRunStatusList}` : sql`1`}
          ORDER BY started_at ASC, run_id ASC LIMIT ${input.limit + 1}`
        const [counts] = yield* sql<{
          readonly any_active: number
          readonly pending: number
          readonly running: number
        }>`SELECT
            EXISTS (SELECT 1 FROM chat_runs WHERE status IN ${activeRunStatusList}) AS any_active,
            (SELECT COUNT(*) FROM automation_deliveries WHERE status = 'pending') AS pending,
            (SELECT COUNT(*) FROM code_mode_scripts WHERE status = 'running') AS running`
        return {
          runs: rows.slice(0, input.limit).map((r) => ({
            runId: r.run_id,
            sessionId: r.session_id,
            status: r.status,
            active: r.active === 1,
            startedAt: r.started_at
          })),
          more: rows.length > input.limit,
          anyActive: counts?.any_active === 1,
          pendingDeliveries: counts?.pending ?? 0,
          runningScripts: counts?.running ?? 0
        }
      },
      Effect.mapError(mapQ("active", "Could not list runs"))
    ),
    planLimitPauses: Effect.fn("SqliteRunQueries.planLimitPauses")(
      function* () {
        const rows = yield* sql<{
          readonly session_ref: string
          readonly reason: string
          readonly until: string
          readonly automation_ref: string | null
        }>`SELECT (SELECT public_ref FROM sessions WHERE session_id = chat_runs.session_id) AS session_ref,
            json_extract(metadata_json, '$.quota_pause.reason') AS reason,
            ${quotaPauseUntil(sql, sql`metadata_json`)} AS until,
            (SELECT automation_ref FROM scheduled_tasks
              WHERE task_id = json_extract(metadata_json, '$.automation.task_id')) AS automation_ref
          FROM chat_runs WHERE ${parkedOnQuota(sql, sql`status`, sql`metadata_json`)}
          ORDER BY until, run_id LIMIT 200`
        return rows.map((r) => ({
          sessionRef: r.session_ref,
          reason: r.reason,
          until: r.until,
          automationRef: r.automation_ref
        }))
      },
      Effect.mapError(mapQ("plan_limit_pauses", "Could not list runs paused on a plan limit"))
    )
  })
}
