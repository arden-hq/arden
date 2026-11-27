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

const compareReleaseVersions = (left: string, right: string) => {
  const a = RELEASE_VERSION.exec(left)
  const b = RELEASE_VERSION.exec(right)
  if (a === null || b === null) return undefined
  for (const index of [1, 2, 3]) {
    const difference = Number(a[index]) - Number(b[index])
    if (difference !== 0) return difference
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

const VersionRecord = Schema.Struct({ version: Schema.String })
const decodeVersionRecord = Schema.decodeUnknownOption(Schema.fromJsonString(VersionRecord))

const guardDataVersion = Effect.fn("SqlitePersistence.guardDataVersion")(function* (
  storage: ReleaseStorage
) {
  const file = join(storage.dataDir, VERSION_FILE)
  const text = yield* Effect.try(() => readFileSync(file, "utf8")).pipe(
    Effect.orElseSucceed(() => undefined)
  )
  const recorded =
    text === undefined
      ? undefined
      : Option.getOrUndefined(Option.map(decodeVersionRecord(text), (record) => record.version))
  const verdict = dataVersionVerdict(recorded, storage.appVersion)
  if (verdict.kind === MIGRATION_PLAN.newer) {
    return yield* new StorageStartupError({
      operation: NEWER_DATA_OPERATION,
      message: `This data was last opened by Arden ${verdict.recorded}, which is newer than this Arden ${storage.appVersion}. Install ${verdict.recorded} or newer.`
    })
  }
  return verdict.record
})

export const prepareReleaseStorage = Effect.fn("SqlitePersistence.prepareReleaseStorage")(
  function* (filename: string, storage: ReleaseStorage) {
    const version = yield* guardDataVersion(storage)
    yield* migrateAtStartup(filename)
    return version === undefined ? undefined : { storage, version }
  }
)

export const recordDataVersion = Effect.fn("SqlitePersistence.recordDataVersion")(function* (
  storage: ReleaseStorage,
  record: string
) {
  const file = join(storage.dataDir, VERSION_FILE)
  yield* Effect.try(() => {
    writeAtomicSync(file, `${JSON.stringify({ version: record })}\n`)
  }).pipe(Effect.catch((cause) => Effect.logWarning("Could not record the app version", { cause })))
})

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
    catch: (cause) => releaseSafetyInitError("Could not read the SQLite schema version", cause)
  })
  if (plan.kind === MIGRATION_PLAN.newer) return yield* newerDataError(plan.version)
  if (plan.kind === MIGRATION_PLAN.unsupported) return yield* unsupportedDataError(plan.problems)
  if (plan.kind !== MIGRATION_PLAN.pending) return
  yield* diagnostics.startupPhase("schema_conversion_started")
  yield* flushHostPort
  const database = yield* Effect.try({
    try: () => openDatabaseForMigration(filename),
    catch: (cause) =>
      releaseSafetyInitError(
        isDatabaseBusy(cause)
          ? "Another Arden process has this data open; quit it and start Arden again"
          : "Could not open the SQLite database to migrate it",
        cause
      )
  })
  const outcome = yield* runPendingMigrations(database).pipe(
    Effect.map((plan): MigrationOutcome => ({ kind: "done", plan })),
    Effect.catch((failure) => Effect.succeed<MigrationOutcome>({ kind: "failed", ...failure })),
    Effect.ensuring(Effect.sync(() => database.close()))
  )
  if (outcome.kind === "failed") {
    return yield* new StorageStartupError({
      operation:
        outcome.cause instanceof MigrationError ? SCHEMA_CONVERT_FAILED_OPERATION : "initialize",
      message:
        outcome.cause instanceof MigrationError
          ? outcome.cause.message
          : "Could not migrate the SQLite database",
      cause: outcome.cause
    })
  }
  if (outcome.plan.kind === MIGRATION_PLAN.newer) return yield* newerDataError(outcome.plan.version)
  if (outcome.plan.kind === MIGRATION_PLAN.unsupported)
    return yield* unsupportedDataError(outcome.plan.problems)
  if (outcome.plan.kind === MIGRATION_PLAN.pending) {
    yield* Effect.logInfo("Migrated the database", {
      from: outcome.plan.from,
      to: LATEST_SCHEMA_VERSION
    })
  }
})

const runPendingMigrations = Effect.fn("SqlitePersistence.runPendingMigrations")(function* (
  database: DatabaseSync
) {
  const diagnostics = yield* Diagnostics
  const attempt = <A>(run: () => A) =>
    Effect.try({ try: run, catch: (cause): MigrationRunFailure => ({ cause }) })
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

interface MigrationRunFailure {
  readonly cause: unknown
}

const flushHostPort = Effect.sleep(0).pipe(
  Effect.andThen(
    Effect.callback<void>((resume) => {
      const immediate = setImmediate(() => resume(Effect.void))
      return Effect.sync(() => clearImmediate(immediate))
    })
  )
)

type MigrationOutcome =
  | { readonly kind: "done"; readonly plan: MigrationPlan }
  | { readonly kind: "failed"; readonly cause: unknown }

const newerDataError = (version: number) =>
  new StorageStartupError({
    operation: NEWER_DATA_OPERATION,
    message: `This data was written by a newer Arden (database version ${version}; this Arden reads up to ${LATEST_SCHEMA_VERSION}). Install the newest Arden.`
  })

const unsupportedDataError = (problems: ReadonlyArray<string>) =>
  new StorageStartupError({
    operation: "initialize",
    message: problems.join("; ")
  })

const releaseSafetyInitError = (message: string, cause: unknown) =>
  new StorageStartupError({ operation: "initialize", message, cause })

export const initError = (message: string, cause?: unknown): StorageStartupError =>
  new StorageStartupError({
    operation: "initialize",
    message,
    ...(cause === undefined ? {} : { cause })
  })

const probePragma = Effect.fn("SqlitePersistence.probePragma")(function* (
  sql: SqlClient.SqlClient,
  pragma: "auto_vacuum" | "synchronous"
) {
  const rows = yield* sql
    .unsafe<Record<string, unknown>>(`PRAGMA ${pragma}`)
    .pipe(Effect.mapError((cause) => initError(`Could not inspect SQLite ${pragma}`, cause)))
  const value = rows[0]?.[pragma]
  if (typeof value !== "number") {
    return yield* initError(`SQLite did not report ${pragma}`)
  }
  return value
})

const SQLITE_WAL_JOURNAL_MODE = "wal"
const SQLITE_MEMORY_JOURNAL_MODE = "memory"
const SQLITE_MAIN_DATABASE = "main"

const verifyJournalMode = Effect.fn("SqlitePersistence.verifyJournalMode")(function* (
  sql: SqlClient.SqlClient
) {
  const rows = yield* sql
    .unsafe<{ readonly journal_mode: unknown }>("PRAGMA journal_mode")
    .pipe(Effect.mapError((cause) => initError("Could not inspect SQLite journal mode", cause)))
  const journalMode = rows[0]?.journal_mode
  if (journalMode === SQLITE_WAL_JOURNAL_MODE) return
  if (journalMode === SQLITE_MEMORY_JOURNAL_MODE) {
    const databases = yield* sql
      .unsafe<{
        readonly name: unknown
        readonly file: unknown
      }>("PRAGMA database_list")
      .pipe(Effect.mapError((cause) => initError("Could not inspect SQLite database files", cause)))
    if (
      databases.some((database) => database.name === SQLITE_MAIN_DATABASE && database.file === "")
    )
      return
  }
  return yield* initError(
    `SQLite journal mode is ${String(journalMode)}; file-backed current storage requires WAL`
  )
})

const configureConnection = Effect.fn("SqlitePersistence.configureConnection")(function* (
  sql: SqlClient.SqlClient
) {
  yield* verifyJournalMode(sql)
  yield* sql
    .unsafe("PRAGMA synchronous = NORMAL")
    .pipe(
      Effect.mapError((cause) => initError("Could not configure SQLite synchronous mode", cause))
    )
  const synchronous = yield* probePragma(sql, "synchronous")
  if (synchronous !== 1) {
    return yield* initError(
      `SQLite synchronous mode is ${synchronous}; the current storage baseline requires NORMAL (1)`
    )
  }
})

const prepareFreshStorage = Effect.fn("SqlitePersistence.prepareFreshStorage")(function* (
  sql: SqlClient.SqlClient
) {
  yield* sql
    .unsafe("PRAGMA auto_vacuum = INCREMENTAL")
    .pipe(
      Effect.mapError((cause) =>
        initError("Could not configure SQLite incremental auto-vacuum", cause)
      )
    )
  let autoVacuum = yield* probePragma(sql, "auto_vacuum")
  if (autoVacuum !== 2) {
    yield* sql
      .unsafe("VACUUM")
      .pipe(
        Effect.mapError((cause) =>
          initError("Could not initialize SQLite incremental auto-vacuum", cause)
        )
      )
    autoVacuum = yield* probePragma(sql, "auto_vacuum")
  }
  if (autoVacuum !== 2) {
    return yield* initError(
      `SQLite auto_vacuum mode is ${autoVacuum}; the current storage baseline requires INCREMENTAL (2)`
    )
  }
})

const readLiveSchemaManifest = (sql: SqlClient.SqlClient) =>
  sql<SchemaManifestRow>`
    SELECT type, name, tbl_name, sql
    FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*'
    ORDER BY type, name
  `.pipe(
    Effect.mapError((cause) => initError("Could not inspect the SQLite schema manifest", cause))
  )

const probeSchemaManifest = Effect.fn("SqlitePersistence.probeSchemaManifest")(function* (
  sql: SqlClient.SqlClient
) {
  const diagnostics = yield* Diagnostics
  const referenceRows = yield* Effect.try({
    try: buildReferenceSchemaManifest,
    catch: (cause) => initError("Could not build the current SQLite schema manifest", cause)
  })
  const liveRows = yield* readLiveSchemaManifest(sql)
  const reference = new Set(referenceRows.map(schemaIdentity))
  const foreignTables = liveRows.filter(
    (row) => row.type === SQLITE_OBJECT_TYPE.table && !reference.has(schemaIdentity(row))
  )
  const foreignReferences = new Map(
    yield* Effect.forEach(foreignTables, (row) =>
      sql<{ readonly target: string }>`
      SELECT "table" AS target FROM pragma_foreign_key_list(${row.name}) ORDER BY id, seq
    `.pipe(
        Effect.map((references) => [row.name, references.map((item) => item.target)] as const),
        Effect.mapError((cause) =>
          initError(`Could not inspect foreign table dependencies for ${row.name}`, cause)
        )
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
        const separator = identity.indexOf(":")
        return diagnostics.operational({
          code: "storage.schema_drift",
          severity: "error",
          cause: problem,
          objectType: separator < 0 ? "manifest" : identity.slice(0, separator),
          objectName: separator < 0 ? identity : identity.slice(separator + 1),
          verdict: "owned_fatal"
        })
      },
      { discard: true }
    )
    return yield* initError(
      `SQLite schema manifest is incompatible; ${verdict.problems.join("; ")}`
    )
  }
  if (verdict.kind === SCHEMA_MANIFEST_VERDICT.conversionRequired) {
    return yield* initError(
      `SQLite schema is missing: ${verdict.missing
        .map((row) => `${row.type}:${row.name}`)
        .join(", ")}`
    )
  }
})

const probeSchemaVersion = Effect.fn("SqlitePersistence.probeSchemaVersion")(function* (
  sql: SqlClient.SqlClient
) {
  const rows = yield* sql<{ readonly user_version: number }>`PRAGMA user_version`.pipe(
    Effect.mapError((cause) => initError("Could not read the SQLite schema version", cause))
  )
  const version = rows[0]?.user_version
  if (version !== LATEST_SCHEMA_VERSION) {
    return yield* initError(
      `SQLite schema version is ${String(version)}; this build requires ${LATEST_SCHEMA_VERSION}`
    )
  }
})

const probeModelSettingsSingleton = Effect.fn("SqlitePersistence.probeModelSettingsSingleton")(
  function* (sql: SqlClient.SqlClient) {
    const rows = yield* sql<{ readonly singleton_id: number }>`
    SELECT singleton_id FROM model_settings
  `.pipe(
      Effect.mapError((cause) => initError("Could not inspect the model settings singleton", cause))
    )
    if (rows.length !== 1 || rows[0]?.singleton_id !== 1) {
      return yield* initError("SQLite model settings singleton is not the current baseline")
    }
  }
)

export const initializeSchema = Effect.fn("SqlitePersistence.initializeSchema")(function* (
  sql: SqlClient.SqlClient
) {
  yield* configureConnection(sql)
  yield* sql
    .unsafe("PRAGMA foreign_keys = ON")
    .pipe(Effect.mapError((cause) => initError("Could not enable SQLite foreign keys", cause)))
  const existing = yield* sql<{ readonly present: number }>`
    SELECT 1 AS present FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*'
    LIMIT 1
  `.pipe(Effect.mapError((cause) => initError("Could not inspect SQLite schema", cause)))
  if (existing.length === 0) {
    yield* prepareFreshStorage(sql)
    yield* sql
      .withTransaction(
        Effect.forEach(databaseSchema.statements, (statement) => sql.unsafe(statement), {
          discard: true
        }).pipe(Effect.andThen(sql.unsafe(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION}`)))
      )
      .pipe(Effect.mapError((cause) => initError("Could not initialize SQLite schema", cause)))
  }
  yield* probeSchemaManifest(sql)
  yield* probeSchemaVersion(sql)
  yield* probeModelSettingsSingleton(sql)
})
