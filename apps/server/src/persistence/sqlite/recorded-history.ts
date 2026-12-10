import type { SqlClient, SqlError } from "effect/unstable/sql"
import { DateTime, Effect, Schema } from "effect"

import type { PersistenceDeps, Writer } from "./deps.js"
import type { UnitOfWork } from "../unit-of-work.js"
import { DAILY_SUMMARY_AUTOMATION_ID, MEMORY_DREAM_AUTOMATION_ID } from "../automations/model.js"
import {
  POSITION_ADVANCE,
  type PositionAdvance,
  type ReaderPosition,
  ReaderPositionError,
  ReaderPositions
} from "../reader-position.js"
import {
  RECORDED_HISTORY_ENTRY_KIND,
  RECORDED_HISTORY_NEXT,
  RECORDED_HISTORY_THROUGH,
  RecordedHistoryEntrySchema,
  RecordedHistoryError,
  type RecordedHistoryInput,
  type RecordedHistoryPage,
  RecordedHistoryQuerySchema
} from "../history.js"
import { automationPositionNamespace } from "./automation-auto-pause.js"

const Commit = Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u)))
const Day = Schema.String.check(Schema.isPattern(/^\d{4}-\d{2}-\d{2}$/u))
const ISO_INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u

const isValidIsoInstant = (value: string): boolean =>
  ISO_INSTANT_PATTERN.test(value) && !Number.isNaN(Date.parse(value))

const DreamCursor = Schema.String.check(
  Schema.makeFilter((value) => {
    const parts = value.split("..")
    if (parts.length === 1) return isValidIsoInstant(parts[0] ?? "")
    if (parts.length === 2) {
      const [start, end] = parts
      return (
        start !== undefined &&
        end !== undefined &&
        isValidIsoInstant(start) &&
        isValidIsoInstant(end) &&
        Date.parse(start) < Date.parse(end)
      )
    }
    return false
  })
)

const READERS = {
  publication: {
    name: "Wiki publication",
    namespace: "wiki_publication",
    field: "revision",
    value: Commit
  },
  maintenance: {
    name: "Wiki Maintenance",
    namespace: "wiki_maintenance",
    field: "processedHead",
    value: Commit
  },
  maintenanceHygiene: {
    name: "Wiki Maintenance Hygiene",
    namespace: "wiki_maintenance_hygiene",
    field: "fingerprint",
    value: Commit
  },
  dailySummary: {
    name: "Daily Summary",
    namespace: automationPositionNamespace(DAILY_SUMMARY_AUTOMATION_ID),
    field: "settledDay",
    value: Day
  },
  memoryDream: {
    name: "Memory Dream",
    namespace: automationPositionNamespace(MEMORY_DREAM_AUTOMATION_ID),
    field: "windowEnd",
    value: DreamCursor
  }
} as const

type Reader = keyof typeof READERS
type PositionOf<R extends Reader> = (typeof READERS)[R]["value"]["Type"]
type PositionError = ReaderPositionError | SqlError.SqlError

interface ReaderPositionStore<R extends Reader> {
  readonly start: (
    sql: SqlClient.SqlClient,
    initial: PositionOf<R>
  ) => Effect.Effect<PositionOf<R>, PositionError, UnitOfWork>
  readonly read: (sql: SqlClient.SqlClient) => Effect.Effect<PositionOf<R>, PositionError>
  readonly advance: (
    sql: SqlClient.SqlClient,
    input: { readonly expected: PositionOf<R>; readonly next: PositionOf<R> }
  ) => Effect.Effect<PositionAdvance, PositionError, UnitOfWork>
  readonly on: (writer: Writer) => ReaderPosition<PositionOf<R>>
}

export const readerPosition = <R extends Reader>(reader: R): ReaderPositionStore<R> => {
  const { name, namespace, field } = READERS[reader]
  const Position = READERS[reader].value as Schema.Codec<PositionOf<R>>
  const State = Schema.fromJsonString(Schema.Record(Schema.String, Position))
  const failure =
    (reason: ReaderPositionError["reason"], message: string) =>
    (cause?: unknown): ReaderPositionError =>
      new ReaderPositionError({
        reason,
        message: `The ${name} position ${message}`,
        ...(cause === undefined ? {} : { cause })
      })
  const valid = (position: PositionOf<R>) =>
    Schema.decodeUnknownEffect(Position)(position).pipe(
      Effect.mapError(failure("invalid", `cannot be ${String(position)}`))
    )

  const readRow = Effect.fn("ReaderPosition.readRow")(function* (sql: SqlClient.SqlClient) {
    const rows = yield* sql<{ readonly state: string }>`
      SELECT state FROM monitor_state WHERE namespace = ${namespace} LIMIT 1`
    const raw = rows[0]?.state
    if (raw === undefined) return yield* failure("missing", "is not set")()
    const state = yield* Schema.decodeUnknownEffect(State)(raw).pipe(
      Effect.mapError(failure("corrupt", "is corrupt"))
    )
    const position = state[field]
    if (position === undefined || Object.keys(state).length !== 1)
      return yield* failure("corrupt", "is corrupt")()
    return { raw, position }
  })

  const start = Effect.fn("ReaderPosition.start")(function* (
    sql: SqlClient.SqlClient,
    initial: PositionOf<R>
  ) {
    yield* valid(initial)
    const now = DateTime.formatIso(yield* DateTime.now)
    yield* sql`
        INSERT INTO monitor_state (namespace, state, updated_at)
        VALUES (${namespace}, ${JSON.stringify({ [field]: initial })}, ${now})
        ON CONFLICT(namespace) DO NOTHING`
    return (yield* readRow(sql)).position
  })

  const read = (sql: SqlClient.SqlClient) => readRow(sql).pipe(Effect.map((row) => row.position))

  const advance = Effect.fn("ReaderPosition.advance")(function* (
    sql: SqlClient.SqlClient,
    input: { readonly expected: PositionOf<R>; readonly next: PositionOf<R> }
  ) {
    yield* valid(input.expected)
    yield* valid(input.next)
    const current = yield* readRow(sql)
    if (current.position === input.next) return POSITION_ADVANCE.alreadyThere
    if (current.position !== input.expected) return POSITION_ADVANCE.moved
    const now = DateTime.formatIso(yield* DateTime.now)
    const moved = yield* sql<{ readonly namespace: string }>`
        UPDATE monitor_state SET state = ${JSON.stringify({ [field]: input.next })}, updated_at = ${now}
        WHERE namespace = ${namespace} AND state = ${current.raw}
        RETURNING namespace`
    return moved.length === 0 ? POSITION_ADVANCE.moved : POSITION_ADVANCE.advanced
  })

  const stored = (cause: unknown) =>
    cause instanceof ReaderPositionError ? cause : failure("storage", "could not be stored")(cause)

  const on = (writer: Writer): ReaderPosition<PositionOf<R>> => ({
    start: (initial) => writer.transact(start(writer.sql, initial)).pipe(Effect.mapError(stored)),
    read: () => read(writer.sql).pipe(Effect.mapError(stored)),
    advance: (input) =>
      writer
        .transact(
          advance(writer.sql, input).pipe(
            Effect.filterOrFail(
              (outcome) => outcome !== POSITION_ADVANCE.moved,
              () => failure("moved", "moved before this advance")()
            )
          )
        )
        .pipe(Effect.asVoid, Effect.mapError(stored))
  })

  return { start, read, advance, on }
}

export const makeReaderPositions = ({
  writer
}: {
  readonly writer: Writer
}): {
  readonly maintenance: ReaderPosition<string | null>
  readonly maintenanceHygiene: ReaderPosition<string | null>
  readonly dailySummary: ReaderPosition<string>
  readonly memoryDream: ReaderPosition<string>
} =>
  ReaderPositions.of({
    maintenance: readerPosition("maintenance").on(writer),
    maintenanceHygiene: readerPosition("maintenanceHygiene").on(writer),
    dailySummary: readerPosition("dailySummary").on(writer),
    memoryDream: readerPosition("memoryDream").on(writer)
  })

export const readRecordedHistory = Effect.fn("RecordedHistory.read")(
  function* (
    sql: SqlClient.SqlClient,
    kind: keyof typeof historyTables,
    input: RecordedHistoryInput
  ) {
    const query = yield* Schema.decodeUnknownEffect(RecordedHistoryQuerySchema)(input).pipe(
      Effect.mapError(
        (cause) =>
          new RecordedHistoryError({ reason: "invalid", message: "Invalid history window", cause })
      )
    )
    const selectedTable = historyTables[kind]
    const table = sql.literal(selectedTable.history)
    const owner = sql.literal(selectedTable.owner)
    const key = sql.literal(selectedTable.key)
    const scope = sql.literal("scope" in selectedTable ? selectedTable.scope : "1")
    const exists = yield* sql`SELECT 1 FROM ${owner} WHERE ${key} = ${input.id} AND ${scope}`
    if (exists.length === 0)
      return yield* new RecordedHistoryError({
        reason: "not_found",
        message: "History owner no longer exists"
      })
    const [head] = yield* sql<{
      readonly version: number
    }>`SELECT COALESCE(MAX(version), 0) AS version FROM ${table} WHERE ${key} = ${input.id}`
    const through =
      query.through === RECORDED_HISTORY_THROUGH.version
        ? query.through_version
        : (head?.version ?? 0)
    const after = query.after_version
    if (after > through || through > (head?.version ?? 0))
      return yield* new RecordedHistoryError({
        reason: "invalid",
        message: "History cursor is outside this entity's history"
      })
    const first = yield* sql<{
      readonly kind: string
    }>`SELECT kind FROM ${table} WHERE ${key} = ${input.id} AND version = 1`
    const state = sql.literal("state" in selectedTable ? selectedTable.state : "state_json")
    const rows = yield* sql<{
      readonly version: number
      readonly kind: string
      readonly recorded_at: string
      readonly state_json: string
    }>`
    SELECT version, kind, recorded_at, ${state} AS state_json FROM ${table}
    WHERE ${key} = ${input.id} AND version > ${after} AND version <= ${through}
    ORDER BY version LIMIT ${query.limit + 1}`
    const selected = rows.slice(0, query.limit)
    const entries = yield* Effect.forEach(selected, ({ state_json, ...row }) =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json)))(
        state_json
      ).pipe(
        Effect.flatMap((state) =>
          Schema.decodeUnknownEffect(RecordedHistoryEntrySchema)({ ...row, state })
        )
      )
    )
    let coverage: RecordedHistoryPage["coverage"] = "pending_baseline"
    if (first[0]?.kind === RECORDED_HISTORY_ENTRY_KIND.created) coverage = "from_creation"
    if (first[0]?.kind === RECORDED_HISTORY_ENTRY_KIND.baseline) coverage = "from_baseline"
    return {
      entries,
      through_version: through,
      next: nextPage(rows.length > selected.length, selected.at(-1)?.version),
      coverage
    }
  },
  Effect.mapError((cause) =>
    cause instanceof RecordedHistoryError
      ? cause
      : new RecordedHistoryError({
          reason: "storage",
          message: "Could not read recorded history",
          cause
        })
  )
)

const nextPage = (more: boolean, last: number | undefined) =>
  more && last !== undefined
    ? { kind: RECORDED_HISTORY_NEXT.more, after_version: last }
    : { kind: RECORDED_HISTORY_NEXT.end }

const historyTables = {
  task: { owner: "space_tasks", history: "space_task_revisions", key: "item_id" },
  space: { owner: "spaces", history: "space_revisions", key: "space_id" },
  session: { owner: "sessions", history: "session_revisions", key: "session_id" },
  automation: {
    owner: "scheduled_tasks",
    history: "automation_configuration_revisions",
    key: "task_id",
    scope: "purpose = 'user_automation' AND builtin = 0",
    state:
      "json_set(state_json, '$.instruction', json((SELECT instruction_json FROM automation_instruction_revisions WHERE revision_id = json_extract(state_json, '$.instruction_revision_id') AND task_id = automation_configuration_revisions.task_id)))"
  }
} as const

export const recordedHistoryReader =
  (
    { writer, reader }: Pick<PersistenceDeps, "writer" | "reader">,
    kind: keyof typeof historyTables
  ): ((input: RecordedHistoryInput) => Effect.Effect<RecordedHistoryPage, RecordedHistoryError>) =>
  (input) =>
    writer.snapshot(readRecordedHistory(reader, kind, input)).pipe(
      Effect.mapError((cause) =>
        cause instanceof RecordedHistoryError
          ? cause
          : new RecordedHistoryError({
              reason: "storage",
              message: "Could not open history snapshot",
              cause
            })
      )
    )
