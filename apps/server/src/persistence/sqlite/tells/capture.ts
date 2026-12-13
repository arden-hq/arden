import { execBatch } from "@arden-hq/sqlite-thread"
import { Effect } from "effect"
import type { SqlClient } from "effect/unstable/sql"
import { tableTells, type TableTell, type TellKind } from "./tables.js"
import type { SqlError } from "effect/unstable/sql/SqlError"

export interface Touch {
  readonly kind: TellKind
  readonly id: string | null
  readonly scope: string | null
  readonly source: string
  readonly renamed: number
  readonly unlisted: number
  readonly seq: number
}

type ToldTable = Extract<TableTell, { readonly tell: TellKind }>

const at = (expression: string, row: "NEW" | "OLD") => expression.replaceAll("{row}", row)

const values = (table: string, spec: ToldTable, row: "NEW" | "OLD", flags = "0, 0") =>
  `'${spec.tell}', ${at(spec.id, row)}, ${spec.scope === undefined ? "NULL" : at(spec.scope, row)}, '${table}', ${flags}`

const insertTouch = "INSERT INTO told_touches (kind, id, scope, source, renamed, unlisted)"

const flag = (expression: string | undefined) =>
  expression === undefined ? "0" : `(${expression})`

const triggers = (table: string, spec: ToldTable): ReadonlyArray<string> => {
  const columns = spec.columns === undefined ? "" : ` OF ${spec.columns.join(", ")}`
  const compare = spec.compare ?? spec.columns?.map((column) => `{row}.${column}`)
  const when =
    compare === undefined
      ? ""
      : ` WHEN ${compare.map((value) => `${at(value, "OLD")} IS NOT ${at(value, "NEW")}`).join(" OR ")}`
  const flags = `${flag(spec.nameChanged)}, ${flag(spec.unlistedChanged?.when)}`
  const moved =
    spec.scope === undefined
      ? ""
      : ` ${insertTouch} SELECT ${values(table, spec, "OLD")} WHERE ${at(spec.scope, "OLD")} IS NOT ${at(spec.scope, "NEW")};`
  return [
    `CREATE TEMP TRIGGER IF NOT EXISTS told_${table}_insert AFTER INSERT ON main.${table}
      BEGIN ${insertTouch} VALUES (${values(table, spec, "NEW")}); END`,
    `CREATE TEMP TRIGGER IF NOT EXISTS told_${table}_update AFTER UPDATE${columns} ON main.${table}${when}
      BEGIN ${insertTouch} VALUES (${values(table, spec, "NEW", flags)});${moved} END`,
    `CREATE TEMP TRIGGER IF NOT EXISTS told_${table}_delete AFTER DELETE ON main.${table}
      BEGIN ${insertTouch} VALUES (${values(table, spec, "OLD")}); END`
  ]
}

const toldTables = Object.entries(tableTells).flatMap(([table, spec]: [string, TableTell]) =>
  "tell" in spec ? [{ table, spec }] : []
)

const toldSpec = (source: string) => toldTables.find((told) => told.table === source)?.spec

export const scopedSource = (source: string): boolean => toldSpec(source)?.scope !== undefined

export const scopeKind = (source: string): TellKind | undefined => toldSpec(source)?.scopeTells

export const unlistedKind = (source: string): TellKind | undefined =>
  toldSpec(source)?.unlistedChanged?.tell

const askTables = [
  "run_questions",
  "chat_runs",
  "pending_approvals",
  "pending_decision_visibility",
  "sessions",
  "spaces",
  "space_tasks",
  "space_conversations",
  "scheduled_tasks",
  "shown_asks",
  "journaled_decision_routes"
] as const

const askTriggers = (table: (typeof askTables)[number]): ReadonlyArray<string> => [
  `CREATE TEMP TRIGGER IF NOT EXISTS ask_${table}_insert AFTER INSERT ON main.${table}
    BEGIN INSERT INTO ask_touches VALUES (1); END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS ask_${table}_update AFTER UPDATE ON main.${table}
    BEGIN INSERT INTO ask_touches VALUES (1); END`,
  `CREATE TEMP TRIGGER IF NOT EXISTS ask_${table}_delete AFTER DELETE ON main.${table}
    BEGIN INSERT INTO ask_touches VALUES (1); END`
]

export const captureStatements: ReadonlyArray<string> = [
  `CREATE TEMP TABLE IF NOT EXISTS told_touches (
    kind TEXT NOT NULL, id TEXT, scope TEXT, source TEXT NOT NULL, renamed INTEGER NOT NULL,
    unlisted INTEGER NOT NULL
  )`,
  `CREATE TEMP TABLE IF NOT EXISTS ask_touches (touched INTEGER NOT NULL)`,
  ...toldTables.flatMap(({ table, spec }) => triggers(table, spec)),
  ...askTables.flatMap(askTriggers)
]

export const installCapture = (sql: SqlClient.SqlClient): Effect.Effect<void, SqlError, never> =>
  execBatch(sql, captureStatements)

export const hasAskTouches = (sql: SqlClient.SqlClient): Effect.Effect<boolean, never, never> =>
  sql<{ readonly touched: number }>`SELECT touched FROM temp.ask_touches LIMIT 1`.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.orElseSucceed(() => true)
  )

export const clearAskTouches = (sql: SqlClient.SqlClient): Effect.Effect<void, SqlError, never> =>
  sql`DELETE FROM temp.ask_touches`.pipe(Effect.asVoid)

export const touch = (
  sql: SqlClient.SqlClient,
  kind: TellKind,
  id: string
): Effect.Effect<void, SqlError, never> =>
  sql`INSERT INTO temp.told_touches (kind, id, scope, source, renamed, unlisted)
    VALUES (${kind}, ${id}, NULL, 'told', 0, 0)`.pipe(Effect.asVoid)

export const touchedThrough = (sql: SqlClient.SqlClient): Effect.Effect<number, never, never> =>
  sql<{ readonly seq: number }>`SELECT COALESCE(MAX(rowid), 0) AS seq FROM temp.told_touches`.pipe(
    Effect.map((rows) => rows[0]?.seq ?? 0),
    Effect.orElseSucceed(() => Number.POSITIVE_INFINITY)
  )

export const drainTouches = Effect.fn("Tells.drain")(function* (sql: SqlClient.SqlClient) {
  const touches = yield* sql<Touch>`SELECT rowid AS seq, kind, id, scope, source, renamed, unlisted
    FROM temp.told_touches`
  if (touches.length > 0) yield* sql`DELETE FROM temp.told_touches`
  return touches
})
