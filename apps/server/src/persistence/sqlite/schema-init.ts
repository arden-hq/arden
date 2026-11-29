import { DatabaseSync } from "node:sqlite"
import { Effect, Option, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { writeAtomicSync } from "@arden-hq/std/atomic-file"

import { Diagnostics } from "../../runtime/diagnostics.js"
import { LATEST_SCHEMA_VERSION } from "../migrations/index.js"
import {
  NEWER_DATA_OPERATION,
  SCHEMA_CONVERT_FAILED_OPERATION,
  StorageStartupError
} from "../service.js"
import {
  buildReferenceSchemaManifest,
  classifySchemaManifest,
  SCHEMA_MANIFEST_VERDICT,
  schemaIdentity,
  type SchemaManifestRow,
  SQLITE_OBJECT_TYPE
} from "../schema/manifest.js"
import { databaseSchema } from "../schema/database.js"
import {
  isDatabaseBusy,
  MIGRATION_PLAN,
  MigrationError,
  type MigrationPlan,
  openDatabaseForMigration,
  pendingMigrationSteps,
  planMigrations
} from "../migrations/runner.js"

export interface ReleaseStorage {
  readonly appVersion: string
  readonly dataDir: string
}

const VERSION_FILE = "app-version.json"
const RELEASE_VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-beta\.(0|[1-9]\d*))?$/
const decodeVersionRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ version: Schema.String }))
)

const compareReleaseVersions = (left: string, right: string) => {
  const a = RELEASE_VERSION.exec(left)
  const b = RELEASE_VERSION.exec(right)
  if (a === null || b === null) return undefined
  for (const index of [1, 2, 3]) {
    const diff = Number(a[index]) - Number(b[index])
    if (diff !== 0) return diff
  }
  const betaA = a[4] === undefined ? Number.POSITIVE_INFINITY : Number(a[4])
  const betaB = b[4] === undefined ? Number.POSITIVE_INFINITY : Number(b[4])
  return betaA === betaB ? 0 : Math.sign(betaA - betaB)
}

const dataVersionVerdict = (recorded: string | undefined, current: string) => {
  if (!RELEASE_VERSION.test(current)) return { kind: "open", record: undefined }
  const order = recorded === undefined ? undefined : compareReleaseVersions(recorded, current)
  if (order === undefined) return { kind: "open", record: current }
  if (order > 0 && recorded !== undefined) return { kind: "newer", recorded }
  return { kind: "open", record: order < 0 ? current : undefined }
}

const flushHostPort = Effect.sleep(0).pipe(
  Effect.andThen(
    Effect.callback<void>((resume) => {
      const immediate = setImmediate(() => resume(Effect.void))
      return Effect.sync(() => clearImmediate(immediate))
    })
  )
)

const newerDataError = (version: number) =>
  new StorageStartupError({
    operation: NEWER_DATA_OPERATION,
    message: `This data was written by a newer Arden (database version ${version}; this Arden reads up to ${LATEST_SCHEMA_VERSION}). Install the newest Arden.`
  })

const unsupportedDataError = (problems: ReadonlyArray<string>) =>
  new StorageStartupError({ operation: "initialize", message: problems.join("; ") })

export const initError = (message: string, cause?: unknown): StorageStartupError =>
  new StorageStartupError({
    operation: "initialize",
    message,
    ...(cause === undefined ? {} : { cause })
  })

const preserveInit = (message: string) => (cause: unknown) =>
  cause instanceof StorageStartupError ? cause : initError(message, cause)

export const prepareReleaseStorage = Effect.fn("SqlitePersistence.prepareReleaseStorage")(
  function* (filename: string, storage: ReleaseStorage) {
    const text = yield* Effect.try(() =>
      readFileSync(join(storage.dataDir, VERSION_FILE), "utf8")
    ).pipe(Effect.orElseSucceed(() => undefined))
    const recorded =
      text === undefined
        ? undefined
        : Option.getOrUndefined(Option.map(decodeVersionRecord(text), (r) => r.version))
    const verdict = dataVersionVerdict(recorded, storage.appVersion)
    if (verdict.kind === MIGRATION_PLAN.newer)
      return yield* new StorageStartupError({
        operation: NEWER_DATA_OPERATION,
        message: `This data was last opened by Arden ${verdict.recorded}, which is newer than this Arden ${storage.appVersion}. Install ${verdict.recorded} or newer.`
      })
    yield* migrateAtStartup(filename)
    return verdict.record === undefined ? undefined : { storage, version: verdict.record }
  }
)

export const recordDataVersion = Effect.fn("SqlitePersistence.recordDataVersion")(function* (
  storage: ReleaseStorage,
  record: string
) {
  yield* Effect.try(() => {
    writeAtomicSync(join(storage.dataDir, VERSION_FILE), `${JSON.stringify({ version: record })}\n`)
  }).pipe(Effect.catch((cause) => Effect.logWarning("Could not record the app version", { cause })))
})

const runPendingMigrations = Effect.fn("SqlitePersistence.runPendingMigrations")(function* (
  database: DatabaseSync
) {
  const diagnostics = yield* Diagnostics
  const attempt = <A>(run: () => A) =>
    Effect.try({ try: run, catch: (cause): { readonly cause: unknown } => ({ cause }) })
  const plan = yield* attempt(() => planMigrations(database))
  if (plan.kind !== MIGRATION_PLAN.pending) return plan
  const steps = pendingMigrationSteps(plan)
  for (const [index, step] of steps.entries()) {
    yield* diagnostics.migration({ step: index + 1, total: steps.length, name: step.name })
    yield* flushHostPort
    yield* attempt(() => step.run(database))
  }
  return plan
})

type MigrationOutcome =
  | { readonly kind: "done"; readonly plan: MigrationPlan }
  | { readonly kind: "failed"; readonly cause: unknown }

export const migrateAtStartup = Effect.fn("SqlitePersistence.migrateAtStartup")(function* (
  filename: string
) {
  if (!existsSync(filename)) return
  const diagnostics = yield* Diagnostics
  const plan = yield* Effect.try({
    try: () => {
      const database = new DatabaseSync(filename, { readOnly: true })
      try {
        return planMigrations(database)
      } finally {
        database.close()
      }
    },
    catch: (cause) => initError("Could not read the SQLite schema version", cause)
  })
  if (plan.kind === MIGRATION_PLAN.newer) return yield* newerDataError(plan.version)
  if (plan.kind === MIGRATION_PLAN.unsupported) return yield* unsupportedDataError(plan.problems)
  if (plan.kind !== MIGRATION_PLAN.pending) return
  yield* diagnostics.startupPhase("schema_conversion_started")
  yield* flushHostPort
  const database = yield* Effect.try({
    try: () => openDatabaseForMigration(filename),
    catch: (cause) =>
      initError(
        isDatabaseBusy(cause)
          ? "Another Arden process has this data open; quit it and start Arden again"
          : "Could not open the SQLite database to migrate it",
        cause
      )
  })
  const outcome = yield* runPendingMigrations(database).pipe(
    Effect.map((p): MigrationOutcome => ({ kind: "done", plan: p })),
    Effect.catch((failure) => Effect.succeed<MigrationOutcome>({ kind: "failed", ...failure })),
    Effect.ensuring(Effect.sync(() => database.close()))
  )
  if (outcome.kind === "failed")
    return yield* new StorageStartupError({
      operation:
        outcome.cause instanceof MigrationError ? SCHEMA_CONVERT_FAILED_OPERATION : "initialize",
      message:
        outcome.cause instanceof MigrationError
          ? outcome.cause.message
          : "Could not migrate the SQLite database",
      cause: outcome.cause
    })
  if (outcome.plan.kind === MIGRATION_PLAN.newer) return yield* newerDataError(outcome.plan.version)
  if (outcome.plan.kind === MIGRATION_PLAN.unsupported)
    return yield* unsupportedDataError(outcome.plan.problems)
  if (outcome.plan.kind === MIGRATION_PLAN.pending)
    yield* Effect.logInfo("Migrated the database", {
      from: outcome.plan.from,
      to: LATEST_SCHEMA_VERSION
    })
})

const probePragma = Effect.fn("SqlitePersistence.probePragma")(function* (
  sql: SqlClient.SqlClient,
  pragma: "auto_vacuum" | "synchronous"
) {
  const [row] = yield* sql.unsafe<Record<string, unknown>>(`PRAGMA ${pragma}`)
  const value = row?.[pragma]
  if (typeof value !== "number") return yield* initError(`SQLite did not report ${pragma}`)
  return value
})

const probeSchemaManifest = Effect.fn("SqlitePersistence.probeSchemaManifest")(function* (
  sql: SqlClient.SqlClient
) {
  const diagnostics = yield* Diagnostics
  const referenceRows = yield* Effect.try({
    try: buildReferenceSchemaManifest,
    catch: (cause) => initError("Could not build the current SQLite schema manifest", cause)
  })
  const liveRows = yield* sql<SchemaManifestRow>`
    SELECT type, name, tbl_name, sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name`
  const reference = new Set(referenceRows.map(schemaIdentity))
  const foreignTables = liveRows.filter(
    (row) => row.type === SQLITE_OBJECT_TYPE.table && !reference.has(schemaIdentity(row))
  )
  const foreignReferences = new Map(
    yield* Effect.forEach(foreignTables, (row) =>
      sql<{ readonly target: string }>`
        SELECT "table" AS target FROM pragma_foreign_key_list(${row.name}) ORDER BY id, seq`.pipe(
        Effect.map((refs) => [row.name, refs.map((i) => i.target)] as const)
      )
    )
  )
  const verdict = classifySchemaManifest(referenceRows, liveRows, foreignReferences)
  if (verdict.foreign.length > 0) {
    yield* Effect.logWarning("Foreign SQLite schema objects are present", {
      verdict: "foreign_warning",
      objects: verdict.foreign.map((row) => `${row.type}:${row.name}`).join(", ")
    })
    yield* Effect.forEach(
      verdict.foreign,
      (row) =>
        diagnostics.operational({
          code: "storage.schema_drift",
          severity: "warning",
          objectType: row.type,
          objectName: row.name,
          verdict: "foreign_warning"
        }),
      { discard: true }
    )
  }
  if (verdict.kind === SCHEMA_MANIFEST_VERDICT.incompatible) {
    yield* Effect.forEach(
      verdict.problems,
      (problem) => {
        const identity = problem.split(" ")[0] ?? "manifest:unknown"
        const sep = identity.indexOf(":")
        return diagnostics.operational({
          code: "storage.schema_drift",
          severity: "error",
          cause: problem,
          objectType: sep < 0 ? "manifest" : identity.slice(0, sep),
          objectName: sep < 0 ? identity : identity.slice(sep + 1),
          verdict: "owned_fatal"
        })
      },
      { discard: true }
    )
    return yield* initError(
      `SQLite schema manifest is incompatible; ${verdict.problems.join("; ")}`
    )
  }
  if (verdict.kind === SCHEMA_MANIFEST_VERDICT.conversionRequired)
    return yield* initError(
      `SQLite schema is missing: ${verdict.missing.map((r) => `${r.type}:${r.name}`).join(", ")}`
    )
})

export const initializeSchema = Effect.fn("SqlitePersistence.initializeSchema")(
  function* (sql: SqlClient.SqlClient) {
    const [jmRow] = yield* sql.unsafe<{ readonly journal_mode: unknown }>("PRAGMA journal_mode")
    const journalMode = jmRow?.journal_mode
    if (journalMode !== "wal") {
      const inMemory =
        journalMode === "memory" &&
        (yield* sql.unsafe<{ readonly name: unknown; readonly file: unknown }>(
          "PRAGMA database_list"
        )).some((db) => db.name === "main" && db.file === "")
      if (!inMemory)
        return yield* initError(
          `SQLite journal mode is ${String(journalMode)}; file-backed current storage requires WAL`
        )
    }
    yield* sql.unsafe("PRAGMA synchronous = NORMAL")
    const synchronous = yield* probePragma(sql, "synchronous")
    if (synchronous !== 1)
      return yield* initError(
        `SQLite synchronous mode is ${synchronous}; the current storage baseline requires NORMAL (1)`
      )
    yield* sql.unsafe("PRAGMA foreign_keys = ON")
    const existing = yield* sql`SELECT 1 FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 1`
    if (existing.length === 0) {
      yield* sql.unsafe("PRAGMA auto_vacuum = INCREMENTAL")
      let autoVacuum = yield* probePragma(sql, "auto_vacuum")
      if (autoVacuum !== 2) {
        yield* sql.unsafe("VACUUM")
        autoVacuum = yield* probePragma(sql, "auto_vacuum")
      }
      if (autoVacuum !== 2)
        return yield* initError(
          `SQLite auto_vacuum mode is ${autoVacuum}; the current storage baseline requires INCREMENTAL (2)`
        )
      yield* sql.withTransaction(
        Effect.forEach(databaseSchema.statements, (statement) => sql.unsafe(statement), {
          discard: true
        }).pipe(Effect.andThen(sql.unsafe(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION}`)))
      )
    }
    yield* probeSchemaManifest(sql)
    const [verRow] = yield* sql<{ readonly user_version: number }>`PRAGMA user_version`
    if (verRow?.user_version !== LATEST_SCHEMA_VERSION)
      return yield* initError(
        `SQLite schema version is ${String(verRow?.user_version)}; this build requires ${LATEST_SCHEMA_VERSION}`
      )
    const singleton = yield* sql<{
      readonly singleton_id: number
    }>`SELECT singleton_id FROM model_settings`
    if (singleton.length !== 1 || singleton[0]?.singleton_id !== 1)
      return yield* initError("SQLite model settings singleton is not the current baseline")
  },
  Effect.mapError(preserveInit("Could not initialize SQLite schema"))
)
