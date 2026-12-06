import { inArdenWords } from "../restart-notice.js"
import type { SqlClient, SqlError } from "effect/unstable/sql"
import { ACTIVE_RUN_STATUSES } from "@arden-hq/protocol/runs"
import { BrowserProcedureJobSchema } from "@arden-hq/protocol/browser-procedures"
import { DateTime, Effect, Option, Schema } from "effect"
import { WORKFLOW_STATUS } from "@arden-hq/protocol/workflows"
import { randomUUID } from "node:crypto"
import { type JobLease, JobLeaseLostError } from "@arden-hq/jobs"

import type { WriterDeps } from "./deps.js"
import { BrowserProcedureStore, BrowserProcedureStoreError } from "../browser-procedures/store.js"
import { CALL_CHANGE, type CallChange } from "./script-store.js"
import {
  CAPTURE_LEARNING,
  captureLearning,
  ProcedureEvidenceSchema,
  procedureInputHash,
  type ProcedureJob,
  ProcedurePolicySchema,
  ProcedureSpecSchema,
  type StoredProcedure
} from "../browser-procedures/model.js"
import { RejectedToolResultSchema } from "../tools/store.js"
import {
  activeRunStatusList,
  eligibleBrowserProcedureStatusList,
  restartCutRunSql,
  resultToolStatusList,
  statusSqlList,
  UNRESOLVED_TOOL_STATUSES
} from "./status-sets.js"
import { callChange } from "./run-authority.js"
import { descendantCalls, descendantCallsOfColumns } from "./run-cause.js"
import { fullResultJson } from "./tool-rows.js"
import { jsonText } from "../json.js"
import { type BrowserRunCall, condenseBrowserRun } from "../browser-procedures/condense.js"

const isoAt = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms))

const makeBrowserProcedureJobs = (
  deps: WriterDeps,
  enabled: Effect.Effect<boolean, SqlError.SqlError>
): BrowserProcedureStore["Service"]["jobs"] => {
  const { sql, reader } = deps.writer
  const leased = <A>(id: string, token: string, body: Effect.Effect<A, unknown>) =>
    Effect.runPromise(
      deps.writer.transact(
        Effect.gen(function* () {
          const rows = yield* sql`SELECT id FROM browser_procedure_jobs
            WHERE id=${id} AND lease_token=${token} AND status='running'`
          if (rows.length === 0) return yield* Effect.fail(new JobLeaseLostError(id))
          return yield* body
        })
      )
    )
  return {
    recoverExpired: (at) =>
      Effect.runPromise(
        deps.writer
          .run(
            sql`UPDATE browser_procedure_jobs SET status=CASE WHEN attempts<3 THEN 'pending' ELSE 'failed' END,
              lease_token=NULL,lease_until=NULL,updated_at=${isoAt(at)} WHERE status='running' AND lease_until<=${at}`
          )
          .pipe(Effect.as(0))
      ),
    claim: (input) =>
      Effect.runPromise(
        deps.writer.transact(
          Effect.gen(function* () {
            if (!(yield* enabled)) return []
            const rows = yield* sql<{
              readonly id: string
              readonly run_id: string
              readonly attempts: number
            }>`
              SELECT id,run_id,attempts FROM browser_procedure_jobs
              WHERE status='pending' AND attempts<3 AND (retry_at IS NULL OR retry_at<=${input.now})
              ORDER BY created_at LIMIT ${input.limit}`
            const leases: Array<JobLease<ProcedureJob>> = []
            for (const row of rows) {
              const token = randomUUID()
              yield* sql`UPDATE browser_procedure_jobs SET status='running',attempts=attempts+1,lease_token=${token},
                lease_until=${input.now + input.leaseDurationMs},updated_at=${isoAt(input.now)} WHERE id=${row.id}`
              leases.push({
                id: row.id,
                token,
                attempt: row.attempts + 1,
                payload: { id: row.id, runId: row.run_id, attempts: row.attempts + 1 },
                leasedAt: input.now,
                expiresAt: input.now + input.leaseDurationMs
              })
            }
            return leases
          })
        )
      ),
    renew: (input) =>
      leased(
        input.id,
        input.token,
        Effect.gen(function* () {
          const [row] = yield* sql<{ readonly run_id: string; readonly attempts: number }>`
            SELECT run_id,attempts FROM browser_procedure_jobs WHERE id=${input.id}`
          if (row === undefined) return yield* Effect.fail(new JobLeaseLostError(input.id))
          yield* sql`UPDATE browser_procedure_jobs SET lease_until=${input.now + input.leaseDurationMs} WHERE id=${input.id}`
          return {
            id: input.id,
            token: input.token,
            attempt: row.attempts,
            payload: { id: input.id, runId: row.run_id, attempts: row.attempts },
            leasedAt: input.now,
            expiresAt: input.now + input.leaseDurationMs
          }
        })
      ),
    complete: (input) =>
      leased(
        input.id,
        input.token,
        sql`UPDATE browser_procedure_jobs SET status='completed',lease_token=NULL,lease_until=NULL,error=NULL,updated_at=${isoAt(input.completedAt)} WHERE id=${input.id}`.pipe(
          Effect.asVoid
        )
      ),
    fail: (input) =>
      leased(
        input.id,
        input.token,
        sql`UPDATE browser_procedure_jobs SET status=${input.retryAt === null ? "failed" : "pending"},retry_at=${input.retryAt},error=${input.error},lease_token=NULL,lease_until=NULL,updated_at=${isoAt(input.failedAt)} WHERE id=${input.id}`.pipe(
          Effect.asVoid
        )
      ),
    release: (input) =>
      leased(
        input.id,
        input.token,
        sql`UPDATE browser_procedure_jobs SET status=CASE WHEN attempts<3 THEN 'pending' ELSE 'failed' END,lease_token=NULL,lease_until=NULL,updated_at=${isoAt(input.releasedAt)} WHERE id=${input.id}`.pipe(
          Effect.asVoid
        )
      ),
    nextDueAt: (at) =>
      Effect.runPromise(
        reader<{ readonly at: number | null }>`
          SELECT MIN(retry_at) at FROM browser_procedure_jobs WHERE status='pending' AND retry_at>${at}`.pipe(
          Effect.map((rows) => rows[0]?.at ?? undefined)
        )
      )
  }
}

type ProcedureSettle = "succeeded" | "failed" | "uncertain" | "not_applicable"

const failure = (cause: unknown) =>
  new BrowserProcedureStoreError({ message: "Could not update browser procedures", cause })
const now = DateTime.now.pipe(Effect.map(DateTime.formatIso))
const policyJson = Schema.fromJsonString(ProcedurePolicySchema)
const specJson = Schema.fromJsonString(ProcedureSpecSchema)
const evidenceJson = Schema.fromJsonString(Schema.Array(ProcedureEvidenceSchema))
const jsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
const rejectedResult = Schema.fromJsonString(RejectedToolResultSchema)

const loadRejection = Effect.fn("BrowserProcedures.rejection")(function* (
  sql: SqlClient.SqlClient,
  runId: string,
  toolCallId: string
) {
  const rows = yield* sql<{ readonly result_json: string }>`
    SELECT t.result_json FROM tool_calls t
    JOIN pending_approvals a ON a.run_id=t.run_id AND a.tool_call_id=t.tool_call_id
    WHERE t.run_id=${runId} AND t.tool_call_id IN ${descendantCalls(sql, runId, toolCallId)}
      AND a.kind='tool_approval' AND a.status='rejected' AND t.result_json IS NOT NULL`
  for (const row of rows) {
    const parsed = Schema.decodeUnknownOption(rejectedResult)(row.result_json)
    if (Option.isSome(parsed)) return { feedback: parsed.value.data.approval.feedback ?? null }
  }
  return undefined
})

interface Row {
  readonly id: string
  readonly origin: string
  readonly profile_ref: string
  readonly name: string
  readonly description: string
  readonly status: StoredProcedure["status"]
  readonly enabled: number
  readonly revision: number
  readonly success_count: number
  readonly failure_count: number
  readonly updated_at: string
  readonly specification_json: string
  readonly evidence_json: string
}

const decode = Effect.fn("BrowserProcedures.decode")(function* (row: Row) {
  return {
    id: row.id,
    origin: row.origin,
    profile: row.profile_ref,
    revision: row.revision,
    status: row.status,
    enabled: row.enabled === 1,
    successes: row.success_count,
    failures: row.failure_count,
    updatedAt: row.updated_at,
    spec: yield* Schema.decodeUnknownEffect(specJson)(row.specification_json),
    evidence: yield* Schema.decodeUnknownEffect(evidenceJson)(row.evidence_json)
  }
})

const SETTLED_CANDIDATE_SQL = `r.status NOT IN ${statusSqlList(ACTIVE_RUN_STATUSES)}
  AND NOT EXISTS (SELECT 1 FROM tool_calls t WHERE t.run_id = r.run_id AND t.status IN ${statusSqlList(UNRESOLVED_TOOL_STATUSES)})
  AND NOT EXISTS (SELECT 1 FROM code_mode_scripts s WHERE s.origin_run_id = r.run_id AND s.status = 'running')`

const BROWSER_PROCEDURE_ENQUEUE_SQL = `INSERT OR IGNORE INTO browser_procedure_jobs(id, run_id, status, created_at, updated_at)
  SELECT r.run_id, r.run_id, 'pending', ?, ? FROM browser_procedure_candidates c
  CROSS JOIN chat_runs r ON r.run_id = c.run_id
  WHERE r.status = 'completed' AND r.ended_at >= (SELECT since FROM browser_procedure_settings WHERE singleton = 1)
    AND ${SETTLED_CANDIDATE_SQL}
    AND NOT EXISTS (SELECT 1 FROM browser_procedure_jobs j WHERE j.run_id = r.run_id)
    AND (NOT EXISTS (SELECT 1 FROM browser_procedure_invocations used WHERE used.run_id=r.run_id AND used.status='succeeded')
      OR EXISTS (SELECT 1 FROM tool_calls extra WHERE extra.run_id=r.run_id
        AND extra.tool_name IN ('browser_open','browser_snapshot','browser_act','browser_steps','browser_wait')
        AND (extra.tool_name IN ('browser_act','browser_steps') OR extra.started_at>(SELECT MIN(used.created_at) FROM browser_procedure_invocations used WHERE used.run_id=r.run_id AND used.status='succeeded'))
        AND NOT EXISTS (SELECT 1 FROM browser_procedure_invocations used WHERE used.run_id=r.run_id AND used.status='succeeded' AND extra.tool_call_id IN ${descendantCallsOfColumns("used.run_id", "used.tool_call_id")})))
  ORDER BY r.ended_at DESC`

const BROWSER_PROCEDURE_SETTLE_SQL = `DELETE FROM browser_procedure_candidates
  WHERE run_id IN (SELECT c.run_id FROM browser_procedure_candidates c
    CROSS JOIN chat_runs r ON r.run_id = c.run_id WHERE ${SETTLED_CANDIDATE_SQL})`

export const makeBrowserProcedureStore = (deps: WriterDeps): BrowserProcedureStore["Service"] => {
  const { writer } = deps
  const { sql, reader } = writer
  let cachedEnabled: boolean | undefined
  let cacheVersion = 0
  const enabled = Effect.suspend(() => {
    if (cachedEnabled !== undefined) return Effect.succeed(cachedEnabled)
    const version = cacheVersion
    return reader<{ readonly enabled: number }>`
      SELECT enabled FROM browser_procedure_settings WHERE singleton = 1`.pipe(
      Effect.map((rows) => {
        const value = rows[0]?.enabled === 1
        if (cacheVersion === version) cachedEnabled = value
        return value
      })
    )
  })
  const mayHaveChanged = (runId: string, toolCallId: string) =>
    reader<{ readonly changed: number }>`SELECT EXISTS (
      SELECT 1 FROM tool_calls AS call WHERE call.run_id=${runId}
        AND call.tool_call_id IN ${descendantCalls(reader, runId, toolCallId)}
        AND ${callChange(reader)} != 'none'
    ) changed`.pipe(Effect.map((r) => r[0]?.changed === 1))

  const settle = Effect.fn("BrowserProcedures.settle")(function* (
    runId: string,
    toolCallId: string,
    status: ProcedureSettle
  ) {
    yield* writer.transact(
      Effect.gen(function* () {
        const [row] = yield* sql<{ readonly procedure_id: string; readonly revision: number }>`
          SELECT procedure_id,revision FROM browser_procedure_invocations
          WHERE run_id=${runId} AND tool_call_id=${toolCallId} AND status='running'`
        if (row === undefined) return
        const at = yield* now
        const rejected = yield* loadRejection(sql, runId, toolCallId)
        yield* sql`UPDATE browser_procedure_invocations SET status=${rejected === undefined ? status : "failed"},ended_at=${at}
          WHERE run_id=${runId} AND tool_call_id=${toolCallId}`
        if (rejected !== undefined || status === "not_applicable") return
        yield* sql`UPDATE browser_procedures SET status=CASE WHEN status='suspended' THEN 'suspended' WHEN ${status === "succeeded" ? 1 : 0} THEN 'accepted' ELSE 'suspended' END,
          success_count=success_count+${status === "succeeded" ? 1 : 0}, failure_count=failure_count+${status === "succeeded" ? 0 : 1},updated_at=${at}
          WHERE id=${row.procedure_id} AND revision=${row.revision}`
      })
    )
  })

  return BrowserProcedureStore.of({
    jobs: makeBrowserProcedureJobs(deps, enabled),
    tabOwner: (tabRef) =>
      reader<{
        readonly run_id: string
        readonly parent_tool_call_id: string
        readonly tool_call_id: string
      }>`SELECT i.run_id,i.parent_tool_call_id,i.tool_call_id FROM browser_procedure_invocations i
        JOIN chat_runs r ON r.run_id=i.run_id
        LEFT JOIN code_mode_scripts s ON s.origin_run_id=i.run_id AND s.origin_tool_call_id=i.tool_call_id
        WHERE i.tab_ref=${tabRef} AND i.status='running'
          AND (s.status='running' OR (s.script_ref IS NULL AND (r.status IN ${activeRunStatusList} OR ${restartCutRunSql("r")})))
        ORDER BY i.created_at LIMIT 1`.pipe(
        Effect.map((rows) =>
          rows[0] === undefined
            ? undefined
            : {
                runId: rows[0].run_id,
                parentToolCallId: rows[0].parent_tool_call_id,
                toolCallId: rows[0].tool_call_id
              }
        ),
        Effect.mapError(failure)
      ),
    rejection: (runId, toolCallId) =>
      loadRejection(reader, runId, toolCallId).pipe(Effect.mapError(failure)),
    invocation: Effect.fn("BrowserProcedures.invocation")(function* (runId, parentToolCallId) {
      const [row] = yield* reader<
        Row & {
          readonly input_json: string
          readonly tool_call_id: string
          readonly tab_ref: string
        }
      >`SELECT p.id,p.origin,p.profile_ref,p.name,p.description,p.status,p.enabled,i.revision,p.success_count,p.failure_count,p.updated_at,r.specification_json,r.evidence_json,i.input_json,i.tool_call_id,i.tab_ref
          FROM browser_procedure_invocations i JOIN browser_procedures p ON p.id=i.procedure_id
          JOIN browser_procedure_revisions r ON r.procedure_id=i.procedure_id AND r.revision=i.revision
          WHERE i.run_id=${runId} AND i.parent_tool_call_id=${parentToolCallId}`
      if (row === undefined) return undefined
      return {
        procedure: yield* decode(row),
        input: yield* Schema.decodeUnknownEffect(jsonObject)(row.input_json),
        toolCallId: row.tool_call_id,
        tab: row.tab_ref
      }
    }, Effect.mapError(failure)),
    scope: Effect.fn("BrowserProcedures.scope")(function* (runId, callId) {
      const [row] = yield* reader<{
        readonly origin: string
        readonly profile_ref: string
        readonly tab_ref: string
        readonly read_only: number
        readonly calls: number
        readonly replay: number
        readonly policy_json: string
        readonly tool_call_id: string
      }>`SELECT p.origin,p.profile_ref,i.tab_ref,i.read_only,i.policy_json,i.tool_call_id,
          (SELECT COUNT(*) FROM tool_calls t WHERE t.run_id=i.run_id AND t.tool_call_id IN ${descendantCalls(reader, reader`i.run_id`, reader`i.tool_call_id`)} AND t.tool_call_id<>${callId} AND t.tool_name IN ('browser_snapshot','browser_act','browser_steps','browser_wait','browser_open')) calls,
          EXISTS(SELECT 1 FROM tool_calls completed WHERE completed.run_id=i.run_id AND completed.tool_call_id=${callId} AND completed.status='completed') replay
          FROM browser_procedure_invocations i JOIN browser_procedures p ON p.id=i.procedure_id
          WHERE i.run_id=${runId} AND (${callId}=i.tool_call_id OR ${callId} IN ${descendantCalls(reader, reader`i.run_id`, reader`i.tool_call_id`)})
          ORDER BY length(i.tool_call_id) DESC LIMIT 1`
      return row === undefined
        ? undefined
        : {
            origin: row.origin,
            profile: row.profile_ref,
            tab: row.tab_ref,
            readOnly: row.read_only === 1,
            calls: row.calls,
            replay: row.replay === 1,
            rejected: (yield* loadRejection(reader, runId, row.tool_call_id)) !== undefined,
            policy: yield* Schema.decodeUnknownEffect(policyJson)(row.policy_json)
          }
    }, Effect.mapError(failure)),
    readOnly: (runId, callId) =>
      writer
        .run(
          sql`UPDATE browser_procedure_invocations SET read_only=1
            WHERE run_id=${runId} AND (${callId}=tool_call_id OR ${callId} IN ${descendantCalls(sql, sql`browser_procedure_invocations.run_id`, sql`browser_procedure_invocations.tool_call_id`)})`
        )
        .pipe(Effect.asVoid, Effect.mapError(failure)),
    acted: (runId, toolCallId) =>
      reader<{ readonly acted: number }>`SELECT EXISTS (
        SELECT 1 FROM tool_calls AS call WHERE call.run_id=${runId}
          AND call.tool_call_id IN ${descendantCalls(reader, runId, toolCallId)}
          AND call.tool_name IN ('browser_act','browser_steps')
      ) acted`.pipe(
        Effect.map((r) => r[0]?.acted === 1),
        Effect.mapError(failure)
      ),
    mayHaveChanged: (runId, toolCallId) =>
      mayHaveChanged(runId, toolCallId).pipe(Effect.mapError(failure)),
    get: Effect.fn("BrowserProcedures.get")(function* (id) {
      const [row] =
        yield* reader<Row>`SELECT p.*, r.specification_json, r.evidence_json FROM browser_procedures p
          JOIN browser_procedure_revisions r ON r.procedure_id = p.id AND r.revision = p.revision WHERE p.id = ${id}`
      return row === undefined ? undefined : yield* decode(row)
    }, Effect.mapError(failure)),
    learningEnabled: () => enabled.pipe(Effect.mapError(failure)),
    list: Effect.fn("BrowserProcedures.list")(function* () {
      const procedures =
        yield* reader<Row>`SELECT * FROM browser_procedures ORDER BY updated_at DESC LIMIT 500`
      const jobs = yield* reader<{
        readonly id: string
        readonly status: string
        readonly error: string | null
      }>`
          SELECT id, status, error FROM browser_procedure_jobs WHERE status <> 'completed' ORDER BY created_at DESC LIMIT 30`
      return {
        enabled: yield* enabled,
        procedures: procedures.map((row) => ({
          id: row.id,
          name: row.name,
          description: row.description,
          origin: row.origin,
          profile_ref: row.profile_ref,
          status: row.enabled === 1 ? row.status : ("disabled" as const),
          revision: row.revision,
          success_count: row.success_count,
          failure_count: row.failure_count,
          updated_at: row.updated_at
        })),
        jobs: yield* Schema.decodeUnknownEffect(Schema.Array(BrowserProcedureJobSchema))(
          jobs.map((job) => ({ ...job, error: inArdenWords(job.error) }))
        )
      }
    }, Effect.mapError(failure)),
    eligible: Effect.fn("BrowserProcedures.eligible")(function* (origin, profile) {
      if (!(yield* enabled)) return []
      const rows =
        yield* reader<Row>`SELECT p.*, r.specification_json, r.evidence_json FROM browser_procedures p
          JOIN browser_procedure_revisions r ON r.procedure_id = p.id AND r.revision = p.revision
          WHERE p.origin = ${origin} AND p.profile_ref = ${profile} AND p.enabled = 1
            AND p.status IN ${eligibleBrowserProcedureStatusList} ORDER BY p.success_count DESC LIMIT 25`
      return yield* Effect.forEach(rows, decode)
    }, Effect.mapError(failure)),
    enable: (value, id) =>
      writer
        .run(
          id === undefined
            ? sql`UPDATE browser_procedure_settings SET enabled = ${value ? 1 : 0} WHERE singleton = 1`
            : sql`UPDATE browser_procedures SET enabled = ${value ? 1 : 0} WHERE id = ${id}`
        )
        .pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              if (id === undefined) {
                cacheVersion += 1
                cachedEnabled = value
              }
            })
          ),
          Effect.asVoid,
          Effect.mapError(failure)
        ),
    enqueue: Effect.fn("BrowserProcedures.enqueue")(function* () {
      const waiting = yield* reader`SELECT 1 FROM browser_procedure_candidates LIMIT 1`
      if (waiting.length === 0) return
      const learning = yield* enabled
      const at = yield* now
      yield* writer.transact(
        Effect.gen(function* () {
          if (learning) yield* sql.unsafe(BROWSER_PROCEDURE_ENQUEUE_SQL, [at, at])
          yield* sql.unsafe(BROWSER_PROCEDURE_SETTLE_SQL)
        })
      )
    }, Effect.mapError(failure)),
    recordOutcome: (runId, outcome, reason) =>
      writer
        .run(
          sql`UPDATE browser_procedure_jobs
            SET outcome = ${outcome}, outcome_reason = ${reason.trim().slice(0, 2000) || "No reason given."}
            WHERE run_id = ${runId}`
        )
        .pipe(Effect.asVoid, Effect.mapError(failure)),
    evidence: Effect.fn("BrowserProcedures.evidence")(function* (runId) {
      const [sensitive] = yield* reader<{ readonly blocked: number }>`
          SELECT EXISTS(SELECT 1 FROM tool_calls WHERE run_id=${runId}
            AND (tool_name='browser_ask_secret' OR (tool_name='browser_act' AND json_type(arguments_json,'$.secret') IS NOT NULL))) blocked`
      if (sensitive?.blocked === 1) return undefined
      const [run] = yield* reader<{ readonly session_id: string; readonly ended_at: string }>`
          SELECT r.session_id, r.ended_at FROM chat_runs r WHERE r.run_id = ${runId} AND r.status = 'completed'`
      if (run === undefined) return undefined
      const rows = yield* reader<{
        readonly tool_call_id: string
        readonly tool_name: string
        readonly arguments_json: string
        readonly result_json: string
        readonly changes_state: number
        readonly change: CallChange
      }>`SELECT tool_call_id,tool_name,arguments_json,result_json,changes_state,${callChange(reader)} change FROM tool_calls AS call
          WHERE run_id = ${runId} AND tool_name IN ('browser_open','browser_snapshot','browser_act','browser_steps','browser_wait')
            AND status = 'completed' AND result_json IS NOT NULL ORDER BY started_at,tool_call_id`
      const calls: Array<BrowserRunCall> = []
      for (const row of rows) {
        const raw = yield* Schema.decodeUnknownEffect(jsonObject)(
          yield* writer.withToolResults(fullResultJson(row.result_json))
        )
        const learning = captureLearning(raw["data"])
        if (learning === CAPTURE_LEARNING.sensitive) return undefined
        if (raw["is_error"] === true && row.change === CALL_CHANGE.none) continue
        if (learning === CAPTURE_LEARNING.unmarked) return undefined
        const data = Schema.decodeUnknownOption(jsonObject.to)(raw["data"])
        calls.push({
          id: row.tool_call_id,
          name: row.tool_name,
          args: yield* Schema.decodeUnknownEffect(jsonObject)(row.arguments_json),
          content: jsonText(raw["content"]),
          data: Option.isNone(data) ? {} : data.value,
          isError: raw["is_error"] === true,
          changesState: row.changes_state === 1,
          pageChecked: learning === CAPTURE_LEARNING.safe
        })
      }
      return calls.length === 0
        ? undefined
        : {
            run_id: runId,
            session_id: run.session_id,
            completed_at: run.ended_at,
            ...condenseBrowserRun(calls)
          }
    }, Effect.mapError(failure)),
    publish: (input) =>
      writer
        .transact(
          Effect.gen(function* () {
            const id = input.id ?? `bp-${randomUUID()}`
            const [old] = yield* sql<{ readonly revision: number }>`
              SELECT revision FROM browser_procedures WHERE id = ${id}`
            const revision = (old?.revision ?? 0) + 1
            const at = yield* now
            const spec = yield* Schema.encodeEffect(specJson)(input.spec)
            const evidence = yield* Schema.encodeEffect(evidenceJson)(input.evidence.slice(-5))
            yield* sql`INSERT INTO browser_procedures(id,origin,profile_ref,name,description,status,revision,updated_at)
              VALUES (${id},${input.origin},${input.profile},${input.spec.name},${input.spec.description},'candidate',${revision},${at})
              ON CONFLICT(id) DO UPDATE SET name=excluded.name,description=excluded.description,status='candidate',revision=excluded.revision,updated_at=excluded.updated_at`
            yield* sql`INSERT INTO browser_procedure_revisions(procedure_id,revision,specification_json,evidence_json,created_at) VALUES (${id},${revision},${spec},${evidence},${at})`
            return id
          })
        )
        .pipe(Effect.mapError(failure)),
    begin: (input) =>
      now.pipe(
        Effect.flatMap((at) =>
          writer.run(sql`INSERT OR IGNORE INTO browser_procedure_invocations(run_id,tool_call_id,parent_tool_call_id,input_json,policy_json,procedure_id,revision,input_hash,tab_ref,status,created_at)
            VALUES (${input.runId},${input.toolCallId},${input.parentToolCallId},${JSON.stringify(input.input)},${JSON.stringify(input.policy)},${input.procedure.id},${input.procedure.revision},${procedureInputHash(input.input)},${input.tab},'running',${at})`)
        ),
        Effect.asVoid,
        Effect.mapError(failure)
      ),
    settle: (runId, toolCallId, status) =>
      settle(runId, toolCallId, status).pipe(Effect.mapError(failure)),
    reconcile: Effect.fn("BrowserProcedures.reconcile")(function* () {
      const rows = yield* reader<{
        readonly run_id: string
        readonly tool_call_id: string
        readonly status: string
        readonly result_json: string | null
      }>`SELECT i.run_id,i.tool_call_id,t.status,t.result_json FROM browser_procedure_invocations i
          JOIN tool_calls t ON t.run_id=i.run_id AND t.tool_call_id=i.tool_call_id
          WHERE i.status='running' AND t.status IN ${resultToolStatusList}`
      for (const row of rows) {
        const resultJson =
          row.result_json === null
            ? null
            : yield* writer.withToolResults(fullResultJson(row.result_json))
        const value =
          resultJson === null
            ? undefined
            : yield* Schema.decodeUnknownEffect(jsonObject)(resultJson)
        const outcome = Schema.decodeUnknownOption(
          Schema.Struct({
            data: Schema.Struct({
              value: Schema.Struct({ procedure_verified: Schema.Literal(true) })
            })
          })
        )(value)
        const receipt = Schema.decodeUnknownOption(
          Schema.Struct({
            data: Schema.Struct({ detached: Schema.Struct({ workflow_ref: Schema.String }) })
          })
        )(value)
        if (Option.isSome(receipt)) {
          const [script] = yield* reader<{ readonly status: string; readonly body: string | null }>`
              SELECT s.status,d.body FROM code_mode_scripts s
              LEFT JOIN automation_deliveries d ON json_extract(d.payload,'$.kind')='script_result'
                AND json_extract(d.payload,'$.workflowRef')=s.script_ref AND json_extract(d.payload,'$.attempt')=s.attempt
              WHERE s.origin_run_id=${row.run_id} AND s.origin_tool_call_id=${row.tool_call_id} LIMIT 1`
          if (script === undefined || script.status === WORKFLOW_STATUS.running) continue
          const verified =
            script.body !== null &&
            Option.isSome(
              Schema.decodeUnknownOption(
                Schema.fromJsonString(Schema.Struct({ procedure_verified: Schema.Literal(true) }))
              )(script.body)
            )
          yield* settle(
            row.run_id,
            row.tool_call_id,
            script.status === WORKFLOW_STATUS.succeeded && verified ? "succeeded" : "uncertain"
          )
          continue
        }
        const changed = yield* mayHaveChanged(row.run_id, row.tool_call_id)
        const failureStatus = row.status === "uncertain" || changed ? "uncertain" : "failed"
        yield* settle(
          row.run_id,
          row.tool_call_id,
          row.status !== "uncertain" && Option.isSome(outcome) ? "succeeded" : failureStatus
        )
      }
    }, Effect.mapError(failure))
  })
}
