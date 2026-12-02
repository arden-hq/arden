import { createHash } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Cause, Effect, Exit } from "effect"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import {
  BASELINE_VERSION,
  LATEST_SCHEMA_VERSION,
  migrations,
  type Migration
} from "../src/persistence/migrations/index.js"
import {
  MIGRATION_PLAN,
  MigrationError,
  pendingMigrationSteps,
  planMigrations
} from "../src/persistence/migrations/runner.js"
import {
  buildReferenceSchemaManifest,
  readSchemaManifest,
  schemaIdentity
} from "../src/persistence/schema/manifest.js"
import { StorageStartupError } from "../src/persistence/service.js"
import { migrateAtStartup } from "../src/persistence/sqlite/schema-init.js"
import { releasedMigrationSql } from "./fixtures/migration-sql-pins.js"

const runMigrations = (
  database: DatabaseSync,
  plan: Parameters<typeof pendingMigrationSteps>[0],
  list: ReadonlyArray<Migration> = migrations
): void => {
  try {
    for (const step of pendingMigrationSteps(plan, list)) step.run(database)
  } finally {
    database.exec("PRAGMA foreign_keys = ON")
  }
}

const recording = (database: DatabaseSync, log: string[]): DatabaseSync =>
  new Proxy(database, {
    get: (target, key) => {
      if (key === "exec")
        return (text: string) => {
          log.push(text)
          target.exec(text)
        }
      if (key === "prepare")
        return (text: string) => {
          log.push(text)
          return target.prepare(text)
        }
      const value: unknown = Reflect.get(target, key, target)
      return typeof value === "function" ? value.bind(target) : value
    }
  })

const digest = (texts: ReadonlyArray<string>): string =>
  createHash("sha256").update(JSON.stringify(texts)).digest("hex")

const renderedMigrationSql = (): Readonly<Record<number, string>> => {
  const database = new DatabaseSync(":memory:")
  try {
    for (const statement of baselineStatements) database.exec(statement)
    database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
    const logs = new Map(migrations.map((migration) => [migration.version, [] as string[]]))
    const recorded = migrations.map((migration): Migration => ({
      ...migration,
      up: (target) => migration.up(recording(target, logs.get(migration.version) ?? []))
    }))
    runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, recorded)
    return Object.fromEntries([
      [BASELINE_VERSION, digest(baselineStatements)],
      ...[...logs].map(([version, log]) => [version, digest(log)])
    ])
  } finally {
    database.close()
  }
}

let directory = ""
let filename = ""
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "arden-migrations-"))
  filename = join(directory, "arden.db")
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

const withDatabase = <A>(use: (database: DatabaseSync) => A): A => {
  const database = new DatabaseSync(filename)
  try {
    return use(database)
  } finally {
    database.close()
  }
}

const createBaseline = (version: number = BASELINE_VERSION): void =>
  withDatabase((database) => {
    database.exec("PRAGMA journal_mode = WAL")
    for (const statement of baselineStatements) database.exec(statement)
    database.exec(`PRAGMA user_version = ${version}`)
    database.exec(`INSERT INTO sessions (session_id, public_ref, name, started_at, last_activity)
      VALUES ('kept', 'kept-ref', 'Kept', '2026-09-29T00:00:00Z', '2026-09-29T00:00:00Z')`)
  })

const snapshot = (database: DatabaseSync) => ({
  version: database.prepare("PRAGMA user_version").get(),
  schema: readSchemaManifest(database),
  sessions: database.prepare("SELECT session_id, name FROM sessions").all()
})

const DROPPED_TABLE = /\bDROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:"?(\w+)"?\.)?"?(\w+)"?/giu

// https://www.sqlite.org/foreignkeys.html#fk_schemacommands
const enforcedParentDrops = (list: ReadonlyArray<Migration>): ReadonlyArray<string> => {
  const database = new DatabaseSync(":memory:")
  const referenced = () =>
    new Set(
      database
        .prepare(
          `SELECT DISTINCT lower(f."table") AS parent
           FROM sqlite_schema AS m, pragma_foreign_key_list(m.name) AS f
           WHERE m.type = 'table' AND lower(f."table") <> lower(m.name)`
        )
        .all()
        .map((row) => String(row.parent))
    )
  const offenders: string[] = []
  const watched = list.map((migration): Migration =>
    migration.foreignKeys?.kind !== "enforced"
      ? migration
      : {
          ...migration,
          up: (target) => {
            const check = (text: string) => {
              const parents = referenced()
              for (const [, schema, name] of text.matchAll(DROPPED_TABLE))
                if (schema?.toLowerCase() !== "temp" && parents.has(String(name).toLowerCase()))
                  offenders.push(`${migration.version} ${name}`)
            }
            migration.up(
              new Proxy(target, {
                get: (proxied, key) => {
                  const value: unknown = Reflect.get(proxied, key, proxied)
                  if (typeof value !== "function") return value
                  if (key !== "exec" && key !== "prepare") return value.bind(proxied)
                  return (text: string) => {
                    check(text)
                    return value.call(proxied, text)
                  }
                }
              })
            )
          }
        }
  )
  try {
    for (const statement of baselineStatements) database.exec(statement)
    database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
    runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, watched)
  } finally {
    database.close()
  }
  return offenders
}

describe("schema migrations", () => {
  it("every migration runs the SQL pinned for it", () => {
    expect(renderedMigrationSql()).toEqual(releasedMigrationSql)
  })

  it("no migration that keeps foreign keys on drops a table another table references", () => {
    const parents: Migration = {
      version: BASELINE_VERSION + 1,
      name: "adds_parents",
      foreignKeys: { kind: "enforced" },
      up: (database) => {
        database.exec("CREATE TABLE parents (id INTEGER PRIMARY KEY)")
        database.exec(
          "CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES parents(id))"
        )
        database.exec("CREATE TABLE leaves (id INTEGER PRIMARY KEY)")
      }
    }
    const drops = (version: number, table: string): Migration => ({
      version,
      name: `drops_${table}`,
      foreignKeys: { kind: "enforced" },
      up: (database) => database.exec(`DROP TABLE IF EXISTS "${table}"`)
    })
    expect(
      enforcedParentDrops([
        parents,
        drops(BASELINE_VERSION + 2, "leaves"),
        drops(BASELINE_VERSION + 3, "parents")
      ])
    ).toEqual([`${BASELINE_VERSION + 3} parents`])
    expect(enforcedParentDrops(migrations)).toEqual([])
  })

  it("the baseline plus every migration builds exactly the schema sections declare", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION })
      const migrated = new Map(
        readSchemaManifest(database).map((row) => [schemaIdentity(row), row])
      )
      const declared = new Map(
        buildReferenceSchemaManifest().map((row) => [schemaIdentity(row), row])
      )
      const differences = [...new Set([...migrated.keys(), ...declared.keys()])]
        .filter((identity) => migrated.get(identity)?.sql !== declared.get(identity)?.sql)
        .map((identity) => ({
          identity,
          migrated: migrated.get(identity)?.sql,
          declared: declared.get(identity)?.sql
        }))
      expect(differences).toEqual([])
      expect(database.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION
      })
    } finally {
      database.close()
    }
  })

  it("rolls back a failing migration, keeping every earlier one", () => {
    createBaseline()
    const firstVersion = BASELINE_VERSION + 1
    const secondVersion = BASELINE_VERSION + 2
    const fixtures: ReadonlyArray<Migration> = [
      {
        version: firstVersion,
        name: "adds_notes",
        up: (database) => database.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY)")
      },
      {
        version: secondVersion,
        name: "breaks_midway",
        up: (database) => {
          database.exec("CREATE TABLE doomed (id INTEGER PRIMARY KEY)")
          database.exec("UPDATE sessions SET name = 'Changed'")
          throw new Error("deliberate")
        }
      }
    ]
    const beforeSecond = withDatabase((database) => {
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, fixtures.slice(0, 1))
      return snapshot(database)
    })

    const failed = withDatabase((database) => {
      const plan = planMigrations(database, fixtures)
      if (plan.kind !== "pending") throw new Error(`unexpected ${plan.kind}`)
      try {
        runMigrations(database, plan, fixtures)
        return undefined
      } catch (cause) {
        return { cause, inTransaction: database.isTransaction, after: snapshot(database) }
      }
    })

    expect(failed?.cause).toBeInstanceOf(MigrationError)
    expect(failed?.cause).toMatchObject({ version: secondVersion })
    expect(failed?.inTransaction).toBe(false)
    expect(failed?.after).toEqual(beforeSecond)
    expect(withDatabase((database) => snapshot(database))).toEqual(beforeSecond)
    expect(beforeSecond.version).toEqual({ user_version: firstVersion })
  })

  it("refuses a migration that breaks a reference, however it declares its foreign keys", () => {
    createBaseline()
    const firstVersion = BASELINE_VERSION + 1
    const secondVersion = BASELINE_VERSION + 2
    const parents: Migration = {
      version: firstVersion,
      name: "adds_parents",
      foreignKeys: { kind: "enforced" },
      up: (database) => {
        database.exec("CREATE TABLE parents (id INTEGER PRIMARY KEY)")
        database.exec(
          "CREATE TABLE children (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parents(id) ON DELETE CASCADE)"
        )
        database.exec("INSERT INTO parents (id) VALUES (1), (2)")
        database.exec("INSERT INTO children (id, parent_id) VALUES (10, 1), (20, 2)")
      }
    }
    const dangling: Migration = {
      version: secondVersion,
      name: "writes_dangling",
      foreignKeys: { kind: "enforced" },
      up: (database) => database.exec("INSERT INTO children (id, parent_id) VALUES (30, 99)")
    }
    const wholeDangling: Migration = {
      version: secondVersion,
      name: "writes_dangling_undeclared",
      up: (database) => database.exec("INSERT INTO children (id, parent_id) VALUES (30, 99)")
    }
    const lossyRebuild: Migration = {
      version: secondVersion,
      name: "rebuilds_parents_losing_a_row",
      foreignKeys: { kind: "rebuilds", tables: ["parents"] },
      up: (database) => {
        database.exec("CREATE TABLE parents_next (id INTEGER PRIMARY KEY)")
        database.exec("INSERT INTO parents_next (id) SELECT id FROM parents WHERE id = 1")
        database.exec("DROP TABLE parents")
        database.exec("ALTER TABLE parents_next RENAME TO parents")
      }
    }
    const run = (list: ReadonlyArray<Migration>) =>
      withDatabase((database) => {
        const plan = planMigrations(database, list)
        if (plan.kind !== "pending") throw new Error(`unexpected ${plan.kind}`)
        try {
          runMigrations(database, plan, list)
          return undefined
        } catch (cause) {
          return cause
        }
      })
    const children = () =>
      withDatabase((database) => database.prepare("SELECT id FROM children ORDER BY id").all())

    expect(run([parents])).toBeUndefined()
    expect(run([parents, dangling])).toBeInstanceOf(MigrationError)
    expect(run([parents, wholeDangling])).toBeInstanceOf(MigrationError)
    expect(run([parents, lossyRebuild])).toMatchObject({ version: secondVersion })
    expect(children()).toEqual([{ id: 10 }, { id: 20 }])
    expect(withDatabase((database) => database.prepare("PRAGMA user_version").get())).toEqual({
      user_version: firstVersion
    })
  })

  it("refuses a database a newer build wrote, untouched", async () => {
    createBaseline()
    withDatabase((database) => database.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION + 1}`))
    const before = withDatabase((database) => snapshot(database))

    const result = await Effect.runPromiseExit(migrateAtStartup(filename))

    expect(Exit.isFailure(result)).toBe(true)
    expect(withDatabase((database) => snapshot(database))).toEqual(before)
  })

  it.each([0, 1, BASELINE_VERSION - 1])(
    "refuses a pre-v0.3.0 database at version %i untouched with a clear error",
    async (oldVersion) => {
      createBaseline(oldVersion)
      const before = withDatabase((database) => snapshot(database))

      const plan = withDatabase((database) => planMigrations(database))
      expect(plan.kind).toBe(MIGRATION_PLAN.unsupported)
      if (plan.kind === MIGRATION_PLAN.unsupported) {
        expect(plan.problems.join(" ")).toContain("v0.3.0")
        expect(plan.problems.join(" ")).toContain(String(BASELINE_VERSION))
      }

      const result = await Effect.runPromiseExit(migrateAtStartup(filename))

      expect(Exit.isFailure(result)).toBe(true)
      if (Exit.isFailure(result)) {
        const failure = Cause.squash(result.cause)
        expect(failure).toBeInstanceOf(StorageStartupError)
        expect(Reflect.get(Object(failure), "message")).toContain("v0.3.0")
      }
      expect(withDatabase((database) => snapshot(database))).toEqual(before)
    }
  )

  it("plans a brand-new empty database as fresh", () => {
    const database = new DatabaseSync(":memory:")
    try {
      expect(planMigrations(database)).toEqual({ kind: MIGRATION_PLAN.fresh })
    } finally {
      database.close()
    }
  })

  it("never migrates while another connection has the database open", async () => {
    createBaseline()
    const other = new DatabaseSync(filename)
    other.prepare("SELECT count(*) FROM sessions").get()
    try {
      const result = await Effect.runPromiseExit(migrateAtStartup(filename))
      expect(Exit.isFailure(result)).toBe(true)
    } finally {
      other.close()
    }
    expect(withDatabase((database) => planMigrations(database))).toEqual({
      kind: MIGRATION_PLAN.pending,
      from: BASELINE_VERSION
    })
  })

  it("migration 217 moves compaction handoffs to role handoff, clears search_text, and recounts visible messages", () => {
    createBaseline()
    const beforeHandoff = migrations.filter((m) => m.version < 217)
    const handoffOnly = migrations.filter((m) => m.version === 217)
    const result = withDatabase((database) => {
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, beforeHandoff)
      const at = "2026-11-20T00:00:00.000Z"
      database.exec(`INSERT INTO sessions (
          session_id, public_ref, started_at, last_activity,
          context_from_seq, context_head_seq, active_message_count, visible_message_count
        ) VALUES ('s-1', 'chat-1', '${at}', '${at}', 1, 2, 2, 2)`)
      const reply = JSON.stringify({
        message_id: "m-reply",
        role: "assistant",
        created_at: at,
        content: "Shipped the release."
      })
      const handoff = JSON.stringify({
        message_id: "m-handoff",
        role: "assistant",
        created_at: at,
        content: "[Session State Handoff]\n\n### Active objective\nZebra summary",
        compaction: {
          compaction_id: "m-handoff",
          kind: "session_handoff",
          messages_before: 2,
          messages_after: 1,
          preserved_tail_ids: ["m-reply"]
        }
      })
      database
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at, search_text)
           VALUES ('s-1', 'm-reply', 1, 'assistant', ?, '${at}', 'Shipped the release.')`
        )
        .run(reply)
      database
        .prepare(
          `INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at, search_text)
           VALUES ('s-1', 'm-handoff', 2, 'assistant', ?, '${at}', 'Zebra summary')`
        )
        .run(handoff)
      database.exec(`INSERT INTO chat_compactions (
          compaction_id, session_id, boundary_seq, messages_before, messages_after, created_at
        ) VALUES ('m-handoff', 's-1', 2, 2, 1, '${at}')`)
      runMigrations(database, { kind: "pending", from: 216 }, handoffOnly)
      return {
        rows: database
          .prepare(
            `SELECT message_id, role, json_extract(message_json, '$.role') AS json_role, search_text
             FROM session_messages WHERE session_id = 's-1' ORDER BY seq`
          )
          .all(),
        ftsHits: database
          .prepare(
            `SELECT count(*) AS count FROM session_messages_fts WHERE session_messages_fts MATCH 'Zebra'`
          )
          .get(),
        session: database
          .prepare(`SELECT visible_message_count FROM sessions WHERE session_id = 's-1'`)
          .get()
      }
    })
    expect(result).toEqual({
      rows: [
        {
          message_id: "m-reply",
          role: "assistant",
          json_role: "assistant",
          search_text: "Shipped the release."
        },
        {
          message_id: "m-handoff",
          role: "handoff",
          json_role: "handoff",
          search_text: null
        }
      ],
      ftsHits: { count: 0 },
      session: { visible_message_count: 1 }
    })
  })

  it("migration 218 backfills roleOverrides.aside on existing model_settings rows", () => {
    const upTo217 = migrations.filter((migration) => migration.version <= 217)
    const asideOnly = migrations.filter((migration) => migration.version === 218)
    const stored = withDatabase((database) => {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, upTo217)
      database.exec(`UPDATE model_settings SET settings_json =
        '{"chatModelId":"openai-codex/gpt-6.2-sol","modelReasoningEfforts":{},"roleOverrides":{"background":{"modelId":null,"reasoningEffort":null},"helper":{"modelId":"openai-codex/luna","reasoningEffort":null}}}'
        WHERE singleton_id = 1`)
      runMigrations(database, { kind: "pending", from: 217 }, asideOnly)
      const row = database
        .prepare("SELECT settings_json AS text FROM model_settings WHERE singleton_id = 1")
        .get()
      return JSON.parse(String(row?.text)) as unknown
    })
    expect(stored).toEqual({
      chatModelId: "openai-codex/gpt-6.2-sol",
      modelReasoningEfforts: {},
      roleOverrides: {
        background: { modelId: null, reasoningEffort: null },
        helper: { modelId: "openai-codex/luna", reasoningEffort: null },
        aside: { modelId: null, reasoningEffort: null }
      }
    })
  })
})
