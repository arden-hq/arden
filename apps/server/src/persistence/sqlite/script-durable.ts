import { canonicalJson } from "@arden-hq/std/json"
import { Effect, Schema } from "effect"
import type { SqlClient, SqlError } from "effect/unstable/sql"
import { iso } from "../../runtime/clock.js"
import { liveOrRetryableWorkflowStatusList } from "./status-sets.js"
import {
  SCRIPT_PARKING,
  SCRIPT_WAIT_KIND,
  SCRIPT_WAIT_STATE,
  ScriptDurability,
  ScriptDurabilityError,
  ScriptSessionKv,
  SCRIPT_SCRATCH_LIMITS,
  ScriptWaitResultSchema,
  type ScriptDecisionWrite,
  type ScriptDurableOrigin,
  type ScriptEventFilter,
  type ScriptKvOp,
  type ScriptSegment,
  type ScriptScratchEntry,
  type ScriptWaitResult,
  type ScriptWaitSpec,
  type ScriptWaitState
} from "../scripts/durable.js"
import { PROCESS_EXITED_TOPIC, PROCESS_EXIT_RETENTION_MS } from "../terminals/store.js"
import {
  mayReadScriptEvent,
  NO_EVENT_REACH,
  OWNER_EVENT_ACCESS,
  SCRIPT_EVENT_ACCESS,
  ScriptEventAccessSchema,
  ScriptEventReachSchema,
  type ScriptEventAccess,
  type ScriptEventReach
} from "../scripts/event-access.js"
import type { PersistenceDeps } from "./deps.js"
import { decodeJson } from "./json.js"
import { liveToolStatusList } from "./status-sets.js"
import { commitScriptStateInTransaction, readScriptState } from "./saved-scripts.js"

const EVENT_SCAN_LIMIT = 200

const JsonObject = Schema.Record(Schema.String, Schema.Json)
const ScratchSnapshot = Schema.Record(Schema.String, Schema.String)
const SavedStateSnapshots = Schema.Record(
  Schema.String,
  Schema.Struct({ version: Schema.Natural, values: JsonObject })
)
const FilterSchema = Schema.Struct({ match: JsonObject })

interface WaitRow {
  readonly wait_id: string
  readonly script_ref: string
  readonly segment: number
  readonly kind: string
  readonly wake_at_ms: number | null
  readonly event_topic: string | null
  readonly event_filter_json: string | null
  readonly status: string
  readonly result_json: string | null
  readonly reach_json: string | null
  readonly event_access_json: string | null
}

const durabilityError =
  (message: string, reason: ScriptDurabilityError["reason"] = "storage") =>
  (cause: unknown) =>
    cause instanceof ScriptDurabilityError
      ? cause
      : new ScriptDurabilityError({ reason, message, cause })

const refuse = (message: string, reason: ScriptDurabilityError["reason"] = "invalid") =>
  Effect.fail(new ScriptDurabilityError({ reason, message }))

const waitId = (ref: string, segment: number, seq: number): string => `${ref}#${segment}:${seq}`

const matchesFilter = (
  payload: Readonly<Record<string, Schema.Json>>,
  match: Readonly<Record<string, Schema.Json>>
): boolean =>
  Object.entries(match).every(
    ([key, expected]) =>
      Object.hasOwn(payload, key) && canonicalJson(payload[key] ?? null) === canonicalJson(expected)
  )

const eventCursorSql = (sql: SqlClient.SqlClient) =>
  sql`COALESCE((SELECT seq FROM sqlite_sequence WHERE name = 'script_events'), 0)`

const activeSegment = Effect.fn("ScriptDurability.activeSegment")(function* (
  sql: SqlClient.SqlClient,
  ref: string
) {
  const [row] = yield* sql<{
    readonly segment: number
    readonly session_id: string
    readonly input_json: string | null
    readonly event_cursor: number
    readonly scratch_json: string | null
    readonly saved_state_json: string | null
  }>`SELECT segment, session_id, input_json, event_cursor, scratch_json, saved_state_json FROM script_segments
    WHERE script_ref = ${ref} AND status = 'active'`
  return row
})

const segmentOf = Effect.fn("ScriptDurability.segmentOf")(function* (row: {
  readonly segment: number
  readonly input_json: string | null
}) {
  return {
    segment: row.segment,
    input: row.input_json === null ? undefined : yield* decodeJson(JsonObject, row.input_json)
  } satisfies ScriptSegment
})

const ensureSegment = Effect.fn("ScriptDurability.ensureSegment")(function* (
  sql: SqlClient.SqlClient,
  origin: ScriptDurableOrigin,
  now: number
) {
  const [owner] = yield* sql<{ readonly origin_session_id: string; readonly status: string }>`
    SELECT session.session_id AS origin_session_id, script.status FROM code_mode_scripts AS script
    JOIN sessions AS session ON session.public_ref = script.origin_session_ref
    WHERE script.script_ref = ${origin.ref}`
  if (
    owner !== undefined &&
    (owner.status !== "running" || owner.origin_session_id !== origin.sessionId)
  )
    return yield* refuse("This script is closed or belongs to another chat", "conflict")
  const current = yield* activeSegment(sql, origin.ref)
  if (current !== undefined) {
    if (current.session_id !== origin.sessionId)
      return yield* refuse("This script belongs to another chat", "conflict")
    return current
  }
  yield* sql`INSERT INTO script_segments (script_ref, segment, session_id, status, event_cursor, created_at,
      origin_run_id, origin_tool_call_id)
    VALUES (${origin.ref}, 0, ${origin.sessionId}, 'active', ${eventCursorSql(sql)}, ${iso(now)},
      ${origin.origin?.originRunId ?? null}, ${origin.origin?.originToolCallId ?? null})`
  const created = yield* activeSegment(sql, origin.ref)
  if (created === undefined) return yield* refuse("The script segment was not stored", "storage")
  return created
})

const requireSegment = Effect.fn("ScriptDurability.requireSegment")(function* (
  sql: SqlClient.SqlClient,
  origin: ScriptDurableOrigin,
  segment: number,
  now: number
) {
  const current = yield* ensureSegment(sql, origin, now)
  if (current.segment !== segment)
    return yield* refuse(
      `This script continued as segment ${current.segment}; segment ${segment} is closed`,
      "conflict"
    )
  return current
})

const settle = Effect.fn("ScriptDurability.settle")(function* (
  sql: SqlClient.SqlClient,
  input: {
    readonly waitId: string
    readonly result: ScriptWaitResult
    readonly access: ScriptEventAccess | undefined
    readonly now: number
  }
) {
  const rows = yield* sql<{ readonly wait_id: string }>`UPDATE script_waits
    SET status = 'settled', result_json = ${JSON.stringify(input.result)},
      event_access_json = ${input.access === undefined ? null : JSON.stringify(input.access)},
      settled_at = ${iso(input.now)}
    WHERE wait_id = ${input.waitId} AND status = 'waiting'
    RETURNING wait_id`
  return rows.length > 0
})

const exitTerminalId = (
  topic: string,
  match: Readonly<Record<string, Schema.Json>>
): number | undefined => {
  const terminalId = match["terminal_id"]
  return topic === PROCESS_EXITED_TOPIC && typeof terminalId === "number" ? terminalId : undefined
}

const firstMatchingEvent = Effect.fn("ScriptDurability.firstMatchingEvent")(function* (
  sql: SqlClient.SqlClient,
  wait: {
    readonly topic: string
    readonly after: number
    readonly through: string
    readonly match: Readonly<Record<string, Schema.Json>>
    readonly sessionId: string
    readonly reach: ScriptEventReach
  }
) {
  const { topic, match } = wait
  const scope =
    topic === PROCESS_EXITED_TOPIC ? sql`session_id = ${wait.sessionId}` : sql`session_id IS NULL`
  const terminalId = exitTerminalId(topic, match)
  const selector =
    terminalId === undefined
      ? sql``
      : sql`AND json_extract(payload_json, '$.terminal_id') = ${terminalId}`
  let cursor = terminalId === undefined ? wait.after : 0
  while (true) {
    const rows = yield* sql<{
      readonly seq: number
      readonly payload_json: string
      readonly created_at: string
      readonly session_id: string | null
      readonly access_json: string | null
    }>`SELECT seq, payload_json, created_at, session_id, access_json FROM script_events
      WHERE ${scope} AND topic = ${topic} AND seq > ${cursor} AND created_at <= ${wait.through}
        ${selector}
      ORDER BY seq LIMIT ${EVENT_SCAN_LIMIT}`
    for (const row of rows) {
      const access = yield* storedAccess(row)
      if (!mayReadScriptEvent(wait.reach, wait.sessionId, access)) continue
      const payload = yield* decodeJson(JsonObject, row.payload_json)
      if (matchesFilter(payload, match))
        return { event: { seq: row.seq, topic, at: row.created_at, payload }, access }
    }
    const last = rows.at(-1)
    if (last === undefined || rows.length < EVENT_SCAN_LIMIT) return undefined
    cursor = last.seq
  }
})

const storedAccess = (row: {
  readonly session_id: string | null
  readonly access_json: string | null
}) => {
  if (row.session_id !== null)
    return Effect.succeed<ScriptEventAccess>({
      kind: SCRIPT_EVENT_ACCESS.session,
      session_id: row.session_id
    })
  return row.access_json === null
    ? Effect.succeed(OWNER_EVENT_ACCESS)
    : decodeJson(ScriptEventAccessSchema, row.access_json)
}

const resolveWait = Effect.fn("ScriptDurability.resolveWait")(function* (
  sql: SqlClient.SqlClient,
  row: WaitRow,
  now: number
) {
  if (row.kind === SCRIPT_WAIT_KIND.sleep) {
    if (row.wake_at_ms === null || row.wake_at_ms > now) return { kind: "waiting" } as const
    const result: ScriptWaitResult = { kind: "woke", at: row.wake_at_ms }
    return (yield* settle(sql, { waitId: row.wait_id, result, access: undefined, now }))
      ? ({ kind: "settled", result } as const)
      : ({ kind: "waiting" } as const)
  }
  if (row.event_topic === null || row.event_filter_json === null)
    return yield* refuse("An event wait has no topic", "storage")
  const filter = yield* decodeJson(FilterSchema, row.event_filter_json)
  const [segment] = yield* sql<{ readonly event_cursor: number; readonly session_id: string }>`
    SELECT event_cursor, session_id FROM script_segments
    WHERE script_ref = ${row.script_ref} AND segment = ${row.segment}`
  if (segment === undefined) return yield* refuse("The waiting script has no segment", "storage")
  const found = yield* firstMatchingEvent(sql, {
    topic: row.event_topic,
    after: segment.event_cursor,
    through: iso(Math.min(now, row.wake_at_ms ?? now)),
    match: filter.match,
    sessionId: segment.session_id,
    reach:
      row.reach_json === null
        ? NO_EVENT_REACH
        : yield* decodeJson(ScriptEventReachSchema, row.reach_json)
  })
  if (found !== undefined) {
    const result: ScriptWaitResult = { kind: "event", event: found.event }
    if (!(yield* settle(sql, { waitId: row.wait_id, result, access: found.access, now })))
      return { kind: "waiting" } as const
    if (exitTerminalId(row.event_topic, filter.match) === undefined)
      yield* sql`UPDATE script_segments SET event_cursor = MAX(event_cursor, ${found.event.seq})
        WHERE script_ref = ${row.script_ref} AND segment = ${row.segment}`
    return { kind: "settled", result } as const
  }
  if (row.wake_at_ms === null || row.wake_at_ms > now) return { kind: "waiting" } as const
  const result: ScriptWaitResult = { kind: "timeout", at: row.wake_at_ms }
  return (yield* settle(sql, { waitId: row.wait_id, result, access: undefined, now }))
    ? ({ kind: "settled", result } as const)
    : ({ kind: "waiting" } as const)
})

const sameWait = (row: WaitRow, spec: ScriptWaitSpec): boolean =>
  spec.kind === SCRIPT_WAIT_KIND.sleep
    ? row.kind === SCRIPT_WAIT_KIND.sleep && row.wake_at_ms === spec.wakeAtMs
    : row.kind === SCRIPT_WAIT_KIND.event &&
      row.event_topic === spec.filter.topic &&
      row.wake_at_ms === (spec.timeoutAtMs ?? null) &&
      row.event_filter_json === filterJson(spec.filter)

const filterJson = (filter: ScriptEventFilter): string => canonicalJson({ match: filter.match })

const waitColumns = (sql: SqlClient.SqlClient) =>
  sql`wait_id, script_ref, segment, kind, wake_at_ms, event_topic, event_filter_json, status,
    result_json, reach_json, event_access_json`

const readableSettlement = Effect.fn("ScriptDurability.readableSettlement")(function* (
  row: WaitRow,
  input: { readonly sessionId: string; readonly reach: ScriptEventReach },
  result: ScriptWaitResult
) {
  if (result.kind !== "event") return
  const readable =
    row.event_access_json === null
      ? row.event_topic === PROCESS_EXITED_TOPIC && result.event.topic === PROCESS_EXITED_TOPIC
      : mayReadScriptEvent(
          input.reach,
          input.sessionId,
          yield* decodeJson(ScriptEventAccessSchema, row.event_access_json)
        )
  if (!readable)
    return yield* refuse(
      "This script can no longer read the event that settled its wait",
      "conflict"
    )
})

export const makeScriptDurability = ({
  writer
}: Pick<PersistenceDeps, "writer">): ScriptDurability["Service"] => {
  const sql = writer.sql
  const transact = <A, E>(effect: Effect.Effect<A, E, never>, message: string) =>
    writer.transact(effect).pipe(Effect.mapError(durabilityError(message)))

  const recordDecision = (input: ScriptDecisionWrite) =>
    sql`INSERT INTO script_decisions (
          script_ref, session_id, origin_run_id, origin_tool_call_id, segment,
          decision_key, value_json, created_at
        )
        VALUES (
          ${input.ref}, ${input.sessionId}, ${input.origin.originRunId},
          ${input.origin.originToolCallId}, ${input.segment},
          ${input.key}, ${JSON.stringify(input.value)}, ${iso(input.now)}
        )
        ON CONFLICT(script_ref, session_id, origin_run_id, origin_tool_call_id, segment, decision_key)
        DO NOTHING`.pipe(Effect.asVoid)

  const wait: ScriptDurability["Service"]["wait"] = (input) =>
    transact(
      Effect.gen(function* () {
        yield* requireSegment(sql, input, input.segment, input.now)
        const id = waitId(input.ref, input.segment, input.seq)
        const [existing] = yield* sql<WaitRow>`SELECT ${waitColumns(sql)}
          FROM script_waits WHERE wait_id = ${id}`
        if (existing !== undefined && !sameWait(existing, input.spec))
          return yield* refuse(
            `The script now waits for something else at step ${input.seq}, so it cannot resume from its record`
          )
        const spec = input.spec
        const reach = JSON.stringify(input.reach)
        if (input.origin !== undefined)
          for (const [key, value] of input.decisions ?? [])
            yield* recordDecision({ ...input, origin: input.origin, key, value })
        if (existing === undefined)
          yield* spec.kind === SCRIPT_WAIT_KIND.sleep
            ? sql`INSERT INTO script_waits (wait_id, script_ref, segment, wait_seq, kind,
                wake_at_ms, status, created_at)
              VALUES (${id}, ${input.ref}, ${input.segment}, ${input.seq}, 'sleep',
                ${spec.wakeAtMs}, 'waiting', ${iso(input.now)})`
            : sql`INSERT INTO script_waits (wait_id, script_ref, segment, wait_seq, kind,
                wake_at_ms, event_topic, event_filter_json, status, created_at, reach_json)
              VALUES (${id}, ${input.ref}, ${input.segment}, ${input.seq}, 'event',
                ${spec.timeoutAtMs ?? null}, ${spec.filter.topic}, ${filterJson(spec.filter)},
                'waiting', ${iso(input.now)}, ${reach})`
        else if (spec.kind === SCRIPT_WAIT_KIND.event)
          yield* sql`UPDATE script_waits SET reach_json = ${reach} WHERE wait_id = ${id}`
        const [row] = yield* sql<WaitRow>`SELECT ${waitColumns(sql)}
          FROM script_waits WHERE wait_id = ${id}`
        if (row === undefined) return yield* refuse("The wait was not stored", "storage")
        if (row.status === SCRIPT_WAIT_STATE.settled && row.result_json !== null) {
          const result = yield* decodeJson(ScriptWaitResultSchema, row.result_json)
          yield* readableSettlement(row, input, result)
          return { kind: "settled", result } as const
        }
        return yield* resolveWait(sql, row, input.now)
      }),
      "Could not record the script's wait"
    ).pipe(Effect.map((state): ScriptWaitState => state))

  const sweep: ScriptDurability["Service"]["sweep"] = (now) =>
    transact(
      Effect.gen(function* () {
        yield* sql`DELETE FROM script_segments AS segment
          WHERE segment.origin_run_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM code_mode_scripts AS workflow
              WHERE workflow.script_ref = segment.script_ref AND workflow.status = 'running')
            AND NOT EXISTS (SELECT 1 FROM tool_calls AS call
              WHERE call.run_id = segment.origin_run_id AND call.tool_call_id = segment.origin_tool_call_id
                AND call.status IN ${liveToolStatusList})`
        yield* sql`DELETE FROM script_decisions AS decision
          WHERE NOT EXISTS (SELECT 1 FROM code_mode_scripts AS workflow
              WHERE workflow.script_ref = decision.script_ref
                AND workflow.origin_run_id = decision.origin_run_id
                AND workflow.origin_tool_call_id = decision.origin_tool_call_id
                AND workflow.status IN ${liveOrRetryableWorkflowStatusList})
            AND NOT EXISTS (SELECT 1 FROM tool_calls AS call
              WHERE call.run_id = decision.origin_run_id AND call.tool_call_id = decision.origin_tool_call_id
                AND call.status IN ${liveToolStatusList})`
        yield* sql`DELETE FROM script_variables AS variables
          WHERE NOT EXISTS (SELECT 1 FROM code_mode_scripts AS workflow
              WHERE workflow.script_ref = variables.script_ref
                AND workflow.status IN ${liveOrRetryableWorkflowStatusList})
            AND NOT EXISTS (SELECT 1 FROM tool_calls AS call
              WHERE call.run_id = variables.origin_run_id AND call.tool_call_id = variables.origin_tool_call_id
                AND call.status IN ${liveToolStatusList})`
        const waiting = yield* sql<WaitRow>`SELECT ${waitColumns(sql)} FROM script_waits
          WHERE status = 'waiting' AND (kind = 'event' OR wake_at_ms <= ${now})
          ORDER BY wake_at_ms, wait_id`
        const woken = new Set<string>()
        for (const row of waiting) {
          const state = yield* resolveWait(sql, row, now)
          if (state.kind === SCRIPT_WAIT_STATE.settled) woken.add(row.script_ref)
        }
        yield* sql`DELETE FROM script_events WHERE session_id IS NULL AND seq <= COALESCE(
          (SELECT MIN(event_cursor) FROM script_segments WHERE status = 'active'),
          ${eventCursorSql(sql)})`
        yield* sql`DELETE FROM script_events AS event WHERE session_id IS NOT NULL
          AND created_at < ${iso(now - PROCESS_EXIT_RETENTION_MS)}
          AND NOT EXISTS (SELECT 1 FROM script_segments AS segment
            WHERE segment.session_id = event.session_id AND segment.status = 'active'
              AND segment.event_cursor < event.seq)`
        const pending = yield* sql<{ readonly script_ref: string }>`
          SELECT segment.script_ref FROM script_segments AS segment
          JOIN code_mode_scripts AS script ON script.script_ref = segment.script_ref
          WHERE segment.status = 'active' AND script.status = 'running'
            AND NOT EXISTS (SELECT 1 FROM script_waits AS wait
              WHERE wait.script_ref = segment.script_ref AND wait.segment = segment.segment AND wait.status = 'waiting')
            AND (segment.segment > 0 OR EXISTS (SELECT 1 FROM script_waits AS wait
              WHERE wait.script_ref = segment.script_ref AND wait.segment = segment.segment AND wait.status = 'settled'))`
        for (const row of pending) woken.add(row.script_ref)
        const [next] = yield* sql<{ readonly at: number | null }>`
          SELECT MIN(wake_at_ms) AS at FROM script_waits WHERE status = 'waiting'`
        return { woken: [...woken].sort(), nextWakeAt: next?.at ?? undefined }
      }),
      "Could not wake waiting scripts"
    )

  return ScriptDurability.of({
    segment: (origin) =>
      Effect.gen(function* () {
        const current = yield* activeSegment(writer.reader, origin.ref)
        if (current === undefined) return { segment: 0, input: undefined } satisfies ScriptSegment
        if (current.session_id !== origin.sessionId)
          return yield* refuse("This script belongs to another chat", "conflict")
        return yield* segmentOf(current)
      }).pipe(Effect.mapError(durabilityError("Could not read the script's record"))),
    scratchSnapshot: (input) =>
      transact(
        Effect.gen(function* () {
          const segment = yield* requireSegment(sql, input, input.segment, input.now)
          if (segment.scratch_json !== null) {
            const snapshot = yield* decodeJson(ScratchSnapshot, segment.scratch_json)
            return Object.entries(snapshot).map(([key, json]) => ({ key, json }))
          }
          const snapshot = yield* readScratch(sql, input.sessionId)
          yield* sql`UPDATE script_segments
            SET scratch_json = ${JSON.stringify(Object.fromEntries(snapshot.map(({ key, json }) => [key, json])))}
            WHERE script_ref = ${input.ref} AND segment = ${input.segment}`
          return snapshot
        }),
        "Could not record the chat's scratch for replay"
      ),
    savedStateSnapshot: (input) =>
      transact(
        Effect.gen(function* () {
          const segment = yield* requireSegment(sql, input, input.segment, input.now)
          const saved = yield* decodeJson(SavedStateSnapshots, segment.saved_state_json ?? "{}")
          if (Object.hasOwn(saved, input.slug)) {
            const recorded = saved[input.slug]
            if (recorded !== undefined) return recorded
          }
          const snapshot = yield* readScriptState(sql, input.slug)
          yield* sql`UPDATE script_segments
            SET saved_state_json = ${JSON.stringify({ ...saved, [input.slug]: snapshot })}
            WHERE script_ref = ${input.ref} AND segment = ${input.segment}`
          return snapshot
        }),
        "Could not record saved state for replay"
      ),
    readClock: (input) =>
      transact(
        Effect.gen(function* () {
          yield* requireSegment(sql, input, input.segment, input.now)
          yield* sql`INSERT INTO script_clock_reads (script_ref, segment, seq, at_ms)
            VALUES (${input.ref}, ${input.segment}, ${input.seq}, ${input.now})
            ON CONFLICT(script_ref, segment, seq) DO NOTHING`
          const [row] = yield* sql<{ readonly at_ms: number }>`SELECT at_ms FROM script_clock_reads
            WHERE script_ref = ${input.ref} AND segment = ${input.segment} AND seq = ${input.seq}`
          if (row === undefined) return yield* refuse("The clock read was not stored", "storage")
          return row.at_ms
        }),
        "Could not record the script's clock read"
      ),
    step: (input) =>
      transact(
        Effect.gen(function* () {
          yield* requireSegment(sql, input, input.segment, input.now)
          const [row] = yield* sql<{ readonly op: string; readonly result_json: string }>`
            SELECT op, result_json FROM script_context_ops
            WHERE script_ref = ${input.ref} AND segment = ${input.segment} AND seq = ${input.seq}`
          if (row === undefined) return { kind: "absent" } as const
          if (row.op !== input.op)
            return yield* refuse(
              `The script now calls ${input.op} instead of ${row.op} at step ${input.seq}, so it cannot resume from its record`
            )
          return {
            kind: "recorded",
            result: yield* decodeJson(Schema.Json, row.result_json)
          } as const
        }),
        "Could not read the script's recorded step"
      ),
    recordStep: (input) =>
      transact(
        Effect.gen(function* () {
          yield* requireSegment(sql, input, input.segment, input.now)
          yield* sql`INSERT INTO script_context_ops (script_ref, segment, seq, op, result_json, created_at)
            VALUES (${input.ref}, ${input.segment}, ${input.seq}, ${input.op},
              ${JSON.stringify(input.result)}, ${iso(input.now)})
            ON CONFLICT(script_ref, segment, seq) DO NOTHING`
          const [row] = yield* sql<{ readonly op: string; readonly result_json: string }>`
            SELECT op, result_json FROM script_context_ops
            WHERE script_ref = ${input.ref} AND segment = ${input.segment} AND seq = ${input.seq}`
          if (row === undefined || row.op !== input.op)
            return yield* refuse("The script's step was not stored", "storage")
          return yield* decodeJson(Schema.Json, row.result_json)
        }),
        "Could not record the script's step"
      ),
    wait,
    rollOver: (input) =>
      transact(
        Effect.gen(function* () {
          yield* requireSegment(sql, input, input.segment, input.now)
          const open = yield* sql<{ readonly wait_id: string }>`SELECT wait_id FROM script_waits
            WHERE script_ref = ${input.ref} AND segment = ${input.segment} AND status = 'waiting'
            LIMIT 1`
          if (open.length > 0)
            return yield* refuse("continueAsNew cannot run while one of its waits is open")
          if (input.writes !== undefined) {
            yield* commitScratchInTransaction(sql, input.sessionId, input.writes.scratch, input.now)
            yield* commitScriptStateInTransaction(sql, input.writes.saved)
          }
          const [current] = yield* sql<{ readonly event_cursor: number }>`
            UPDATE script_segments SET status = 'rolled_over', rolled_at = ${iso(input.now)},
              scratch_json = NULL, saved_state_json = NULL
            WHERE script_ref = ${input.ref} AND segment = ${input.segment} AND status = 'active'
            RETURNING event_cursor`
          if (current === undefined)
            return yield* refuse("This script segment already continued", "conflict")
          const next = input.segment + 1
          yield* sql`INSERT INTO script_segments (script_ref, segment, session_id, status,
              input_json, event_cursor, created_at, origin_run_id, origin_tool_call_id)
            VALUES (${input.ref}, ${next}, ${input.sessionId}, 'active',
              ${JSON.stringify(input.nextInput)}, ${current.event_cursor}, ${iso(input.now)},
              ${input.origin?.originRunId ?? null}, ${input.origin?.originToolCallId ?? null})`
          yield* sql`DELETE FROM script_segments
            WHERE script_ref = ${input.ref} AND segment < ${input.segment}`
          yield* sql`DELETE FROM script_clock_reads
            WHERE script_ref = ${input.ref} AND segment = ${input.segment}`
          yield* sql`DELETE FROM script_context_ops
            WHERE script_ref = ${input.ref} AND segment = ${input.segment}`
          yield* sql`DELETE FROM script_waits
            WHERE script_ref = ${input.ref} AND segment = ${input.segment}`
          yield* sql`DELETE FROM script_decisions
            WHERE script_ref = ${input.ref} AND segment = ${input.segment}`
          return { segment: next, input: input.nextInput } satisfies ScriptSegment
        }),
        "Could not continue the script as new"
      ),
    sweep,
    waitingOn: (topic) =>
      writer.reader<{ readonly present: number }>`SELECT 1 AS present FROM script_waits
        WHERE status = 'waiting' AND kind = 'event' AND event_topic = ${topic} LIMIT 1`.pipe(
        Effect.map((rows) => rows.length > 0),
        Effect.mapError(durabilityError("Could not read the script's open event waits"))
      ),
    parking: (ref) =>
      writer.reader<{
        readonly waiting: number
        readonly settled: number
        readonly segment: number | null
      }>`SELECT
          EXISTS (SELECT 1 FROM script_waits AS w JOIN script_segments AS s
            ON s.script_ref = w.script_ref AND s.segment = w.segment AND s.status = 'active'
            WHERE w.script_ref = ${ref} AND w.status = 'waiting') AS waiting,
          EXISTS (SELECT 1 FROM script_waits AS w JOIN script_segments AS s
            ON s.script_ref = w.script_ref AND s.segment = w.segment AND s.status = 'active'
            WHERE w.script_ref = ${ref} AND w.status = 'settled') AS settled,
          (SELECT segment FROM script_segments WHERE script_ref = ${ref} AND status = 'active')
            AS segment`.pipe(
        Effect.map(([row]) => {
          if (row === undefined) return SCRIPT_PARKING.none
          if (row.waiting === 1) return SCRIPT_PARKING.waiting
          if (row.settled === 1 || (row.segment ?? 0) > 0) return SCRIPT_PARKING.woken
          return SCRIPT_PARKING.none
        }),
        Effect.mapError(durabilityError("Could not read whether the script is waiting"))
      ),
    release: (ref, owner) =>
      transact(
        Effect.gen(function* () {
          if (owner === undefined) {
            yield* sql`DELETE FROM script_segments WHERE script_ref = ${ref}`
            yield* sql`DELETE FROM script_decisions
              WHERE script_ref = ${ref}
                AND NOT EXISTS (
                  SELECT 1 FROM code_mode_scripts AS s
                  WHERE s.script_ref = script_decisions.script_ref
                    AND s.origin_run_id = script_decisions.origin_run_id
                    AND s.origin_tool_call_id = script_decisions.origin_tool_call_id
                    AND s.status IN ${liveOrRetryableWorkflowStatusList}
                )`
            yield* sql`DELETE FROM script_variables
              WHERE script_ref = ${ref}
                AND NOT EXISTS (
                  SELECT 1 FROM code_mode_scripts AS s
                  WHERE s.script_ref = script_variables.script_ref
                    AND s.status IN ${liveOrRetryableWorkflowStatusList}
                )`
            return
          }
          yield* sql`DELETE FROM script_segments
            WHERE script_ref = ${ref} AND session_id = ${owner.sessionId}
              AND origin_run_id = ${owner.origin.originRunId}
              AND origin_tool_call_id = ${owner.origin.originToolCallId}`
          yield* sql`DELETE FROM script_decisions
            WHERE script_ref = ${ref} AND session_id = ${owner.sessionId}
              AND origin_run_id = ${owner.origin.originRunId}
              AND origin_tool_call_id = ${owner.origin.originToolCallId}`
          yield* sql`DELETE FROM script_variables
            WHERE script_ref = ${ref} AND session_id = ${owner.sessionId}
              AND origin_run_id = ${owner.origin.originRunId}
              AND origin_tool_call_id = ${owner.origin.originToolCallId}`
        }),
        "Could not release the script's record"
      ),
    decisions: (input) =>
      writer.reader<{ readonly decision_key: string; readonly value_json: string }>`
        SELECT decision_key, value_json FROM script_decisions
        WHERE script_ref = ${input.ref} AND session_id = ${input.sessionId}
          AND origin_run_id = ${input.origin.originRunId}
          AND origin_tool_call_id = ${input.origin.originToolCallId}
          AND segment = ${input.segment}
        ORDER BY created_at, decision_key`.pipe(
        Effect.flatMap((rows) =>
          Effect.forEach(rows, (row) =>
            decodeJson(Schema.Json, row.value_json).pipe(
              Effect.map((value) => ({ key: row.decision_key, value }))
            )
          )
        ),
        Effect.mapError(durabilityError("Could not read the script's recorded decisions"))
      ),
    recordDecision: (input) =>
      transact(recordDecision(input), "Could not record the script's decision"),
    variables: (input) =>
      writer.reader<{ readonly variables_json: string }>`
        SELECT variables_json FROM script_variables
        WHERE script_ref = ${input.ref} AND session_id = ${input.sessionId}
          AND origin_run_id = ${input.origin.originRunId}
          AND origin_tool_call_id = ${input.origin.originToolCallId}`.pipe(
        Effect.map((rows) => rows[0]?.variables_json),
        Effect.mapError(durabilityError("Could not read the script's variables"))
      ),
    recordVariables: (input) =>
      transact(
        sql`INSERT INTO script_variables (
            script_ref, session_id, origin_run_id, origin_tool_call_id, variables_json, created_at
          )
          VALUES (
            ${input.ref}, ${input.sessionId}, ${input.origin.originRunId},
            ${input.origin.originToolCallId}, ${input.variables}, ${iso(input.now)}
          )
          ON CONFLICT(script_ref) DO NOTHING`.pipe(Effect.asVoid),
        "Could not save the script's variables"
      ),
    publish: (input) =>
      transact(publishScriptEventInTransaction(sql, input), "Could not publish the script event")
  })
}

export const publishScriptEventInTransaction = (
  sql: SqlClient.SqlClient,
  input: {
    readonly topic: string
    readonly payload: Readonly<Record<string, Schema.Json>>
    readonly now: number
    readonly access: ScriptEventAccess
  }
): Effect.Effect<number | undefined, SqlError.SqlError> => {
  const sessionId =
    input.access.kind === SCRIPT_EVENT_ACCESS.session ? input.access.session_id : null
  return sql<{
    readonly seq: number
  }>`INSERT INTO script_events (topic, payload_json, created_at, session_id, access_json)
    SELECT ${input.topic}, ${JSON.stringify(input.payload)}, ${iso(input.now)}, ${sessionId},
      ${sessionId === null ? JSON.stringify(input.access) : null}
    WHERE ${sessionId} IS NOT NULL
      OR EXISTS (SELECT 1 FROM script_segments WHERE status = 'active')
    RETURNING seq`.pipe(Effect.map((rows) => rows[0]?.seq))
}

const commitScratchInTransaction = Effect.fn("ScriptDurability.commitScratch")(function* (
  sql: SqlClient.SqlClient,
  sessionId: string,
  ops: ReadonlyArray<ScriptKvOp>,
  now: number
) {
  if (ops.length === 0) return
  yield* Effect.forEach(
    ops,
    (op) =>
      op.kind === "delete"
        ? sql`DELETE FROM script_session_kv
            WHERE session_id = ${sessionId} AND key = ${op.key}`
        : sql`INSERT INTO script_session_kv (session_id, key, value_json, updated_at)
            VALUES (${sessionId}, ${op.key}, ${op.json}, ${iso(now)})
            ON CONFLICT(session_id, key) DO UPDATE
            SET value_json = excluded.value_json, updated_at = excluded.updated_at`,
    { discard: true }
  )
  const [usage] = yield* sql<{
    readonly keys: number
    readonly bytes: number
    readonly largest: number
  }>`
    SELECT COUNT(*) AS keys, COALESCE(SUM(octet_length(value_json)), 0) AS bytes,
      COALESCE(MAX(octet_length(value_json)), 0) AS largest
    FROM script_session_kv WHERE session_id = ${sessionId}`
  if (
    usage !== undefined &&
    (usage.keys > SCRIPT_SCRATCH_LIMITS.keys ||
      usage.bytes > SCRIPT_SCRATCH_LIMITS.sessionBytes ||
      usage.largest > SCRIPT_SCRATCH_LIMITS.valueBytes)
  )
    return yield* refuse("The chat's scratch is full")
})

const readScratch = (sql: SqlClient.SqlClient, sessionId: string) =>
  sql<ScriptScratchEntry>`SELECT key, value_json AS json FROM script_session_kv
    WHERE session_id = ${sessionId} ORDER BY key`

export const makeScriptSessionKv = ({
  writer
}: Pick<PersistenceDeps, "writer">): ScriptSessionKv["Service"] => {
  const sql = writer.sql
  return ScriptSessionKv.of({
    load: (sessionId) =>
      readScratch(writer.reader, sessionId).pipe(
        Effect.mapError(durabilityError("Could not load the chat's scratch"))
      ),
    commit: (input) =>
      writer
        .transact(commitScratchInTransaction(sql, input.sessionId, input.ops, input.now))
        .pipe(Effect.mapError(durabilityError("Could not save the chat's scratch")))
  })
}
