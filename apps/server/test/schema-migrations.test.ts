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
  it("migration 243 removes only legacy tool discovery compatibility from stored chat endpoints", () => {
    createBaseline()
    const through242 = migrations.filter((migration) => migration.version < 243)
    const chat = [
      {
        id: "local",
        models: [
          {
            id: "model-a",
            compat: {
              toolDiscovery: "conversation",
              toolDiscoveryRunner: "code_mode",
              toolChoiceNone: "unenforced",
              parallelToolCalls: true
            }
          },
          { id: "model-b", compat: { toolDiscovery: "mutate_tools" } },
          { id: "model-c" }
        ]
      }
    ]
    const search = { model: "embed", compat: { toolDiscovery: "unrelated" } }
    const result = withDatabase((database) => {
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, through242)
      database
        .prepare("INSERT INTO monitor_state (namespace, state, updated_at) VALUES (?, ?, ?)")
        .run("model_endpoint_settings", JSON.stringify({ chat, search }), "2026-12-18T00:00:00Z")
      runMigrations(database, { kind: "pending", from: 242 })
      return database
        .prepare("SELECT state, updated_at FROM monitor_state WHERE namespace = ?")
        .get("model_endpoint_settings")
    })
    expect(result).toEqual({
      state: JSON.stringify({
        chat: [
          {
            id: "local",
            models: [
              { id: "model-a", compat: { toolChoiceNone: "unenforced", parallelToolCalls: true } },
              { id: "model-b", compat: {} },
              { id: "model-c" }
            ]
          }
        ],
        search
      }),
      updated_at: "2026-12-18T00:00:00Z"
    })
  })
  it.each([
    { noticeId: 443, exitId: 328, lastId: 443 },
    { noticeId: 328, exitId: 443, lastId: 443 }
  ])(
    "migration 248 seeds from terminal notice $noticeId and retained exit $exitId",
    ({ noticeId, exitId, lastId }) => {
      createBaseline()
      const through247 = migrations.filter((migration) => migration.version < 248)
      const seeded = withDatabase((database) => {
        runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, through247)
        const at = "2026-12-18T00:00:00Z"
        database
          .prepare(`INSERT INTO terminal_notices (session_id, client_id, tool_call_id,
        terminal_id, command, approval_mode, state, started_at, updated_at)
        VALUES ('kept', 'client', 'exec', ?, 'true', 'allow', 'running', ?, ?)`)
          .run(noticeId, at, at)
        const publish =
          database.prepare(`INSERT INTO script_events (topic, payload_json, created_at, session_id)
        VALUES (?, ?, ?, 'kept')`)
        publish.run("process.exited", JSON.stringify({ terminal_id: exitId }), at)
        publish.run("process.exited", JSON.stringify({ terminal_id: "9999" }), at)
        publish.run("task.changed", JSON.stringify({ terminal_id: 9999 }), at)
        runMigrations(database, { kind: "pending", from: 247 })
        return database.prepare("SELECT singleton, last_id FROM terminal_id_sequence").all()
      })
      expect(seeded).toEqual([{ singleton: 1, last_id: lastId }])
    }
  )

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

  it("preserves existing rules when indexing rules by origin", () => {
    createBaseline()
    withDatabase((database) => {
      runMigrations(
        database,
        { kind: "pending", from: BASELINE_VERSION },
        migrations.filter((step) => step.version < 235)
      )
      database.exec(`
        INSERT INTO scheduled_tasks (task_id, automation_ref, name, prompt, triggers, created_at, thread_id, purpose)
        VALUES ('job', 'review', 'Review', 'Check', '[]', '2026-11-20T12:00:00Z', 'kept', 'user_automation');
        INSERT INTO permission_rules (rule_id, list_kind, automation_id, subject_kind, tool_name, decision, source_kind)
        VALUES ('a', 'automation', 'job', 'tool', 'browser_act', 'allow', 'settings'),
               ('b', 'automation', 'job', 'tool', 'email_send', 'never', 'settings'),
               ('c', 'automation', 'job', 'tool', 'email_reply', 'ask', 'settings'),
               ('d', 'global', NULL, 'tool', 'email_send', 'allow', 'settings');
      `)
      runMigrations(
        database,
        { kind: "pending", from: 234 },
        migrations.filter((step) => step.version === 235)
      )
      expect(
        database.prepare("SELECT rule_id, decision FROM permission_rules ORDER BY rule_id").all()
      ).toEqual([
        { rule_id: "a", decision: "allow" },
        { rule_id: "b", decision: "never" },
        { rule_id: "c", decision: "ask" },
        { rule_id: "d", decision: "allow" }
      ])
    })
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

  it("migration 221 drops task_proposals, cleans retired rows, and drops space_review CHECK literals", () => {
    const upTo220 = migrations.filter((migration) => migration.version <= 220)
    const retire221 = migrations.filter((migration) => migration.version === 221)
    const at = "2026-12-04T12:00:00.000Z"
    const result = withDatabase((database) => {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, upTo220)

      database.exec(`
        INSERT INTO spaces (space_id, space_ref, name, name_key, kind, created_at, updated_at)
        VALUES ('space-1', 'alpha', 'Alpha', 'alpha', 'ordinary', '${at}', '${at}');

        INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, origin_automation_id)
        VALUES ('auto-chat', 'auto-chat-ref', '${at}', '${at}', 'channel', 'auto-1');

        INSERT INTO scheduled_tasks (task_id, automation_ref, name, prompt, triggers, created_at, thread_id, purpose)
        VALUES ('auto-1', 'auto-1-ref', 'Daily check', 'Check', '[]', '${at}', 'auto-chat', 'user_automation');

        INSERT INTO automation_deliveries (delivery_id, task_id, delivered_at, subject, body, destinations)
        VALUES ('${"b".repeat(64)}', 'auto-1', '${at}', 'Subject', 'Body', '[]');

        INSERT INTO automation_idle_state (task_id, latest_input_sequence, latest_input_at)
        VALUES ('auto-1', 1, '${at}');

        INSERT INTO automation_runs (task_id, automation_ref, origin, purpose, context_mode, started_at, ended_at, status, outcome)
        VALUES ('auto-1', 'auto-1-ref', '{"kind":"automation","automation_id":"auto-1","occurrence_id":"occ-1"}', 'user_automation', 'continue', '${at}', '${at}', 'completed', 'finished');

        INSERT INTO space_tasks (item_id, task_ref, space_id, stable_key, text, status, owner, created_at, updated_at)
        VALUES ('task-1', 'task-1-ref', 'space-1', 'ship', 'Ship it', 'open', 'worker', '${at}', '${at}');

        INSERT INTO task_proposals (proposal_id, place, space_id, dedupe_key, stable_key, text, owner,
          capture_json, sources_json, evidence_revision_key, candidate_hash, revision, seq, status, created_at, updated_at)
        VALUES ('prop-1', 'space', 'space-1', 'k1', 'ship-2', 'Suggested', 'worker',
          '{"basis":"inferred","reason":"x"}', '[]', 'e1', 'h1', 0, 1, 'offered', '${at}', '${at}');

        INSERT INTO data_backfills (name, started_at, updated_at, finished_at)
        VALUES ('task_proposal_revisions_baseline', '${at}', '${at}', '${at}');

        INSERT INTO permission_rules (rule_id, list_kind, subject_kind, tool_name, decision, source_kind, created_at)
        VALUES ('r-propose', 'global', 'tool', 'task_propose', 'allow', 'settings', '${at}'),
               ('r-review', 'global', 'tool', 'space_inference_review', 'allow', 'settings', '${at}'),
               ('r-keep', 'global', 'tool', 'task_start', 'allow', 'settings', '${at}');

        INSERT INTO journal_streams (stream_id, head_sequence)
        VALUES ('automation:events', 3);
        INSERT INTO journal_records (stream_id, sequence, event_type, data_json, attributes_json, created_at)
        VALUES ('automation:events', 1, 'task_proposal_changed', '{"type":"task_proposal_changed"}', '{}', '${at}'),
               ('automation:events', 2, 'entity_changed', '{"type":"entity_changed","kind":"proposal"}', '{}', '${at}'),
               ('automation:events', 3, 'entity_changed', '{"type":"entity_changed","kind":"task"}', '{}', '${at}');
      `)

      runMigrations(database, { kind: "pending", from: 220 }, retire221)

      const droppedTables = database
        .prepare(
          `SELECT name FROM sqlite_schema WHERE type = 'table'
           AND name IN ('task_proposals', 'task_proposal_revisions', 'task_proposal_mutation_links')`
        )
        .all()
      const rejectsSpaceReviewTask = (() => {
        try {
          database.exec(`INSERT INTO scheduled_tasks
            (task_id, automation_ref, name, prompt, triggers, created_at, purpose, owner_space_id)
            VALUES ('space:space-1', 'sr-ref', 'Review', 'Review', '[]', '${at}', 'space_review', 'space-1')`)
          return false
        } catch {
          return true
        }
      })()
      const rejectsSpaceReviewRun = (() => {
        try {
          database.exec(`INSERT INTO automation_runs
            (task_id, origin, purpose, context_mode, started_at, status, outcome)
            VALUES ('space:space-1', '{"kind":"unrecorded"}', 'space_review', 'continue', '${at}', 'completed', 'skipped:space_review_gate')`)
          return false
        } catch {
          return true
        }
      })()
      const rejectsSpaceReviewKey = (() => {
        try {
          database.exec(`INSERT INTO space_job_keys (automation_id, purpose, item_id)
            VALUES ('space:space-1', 'space_review', 'x')`)
          return false
        } catch {
          return true
        }
      })()

      return {
        droppedTables,
        backfills: database
          .prepare(
            "SELECT name FROM data_backfills WHERE name = 'task_proposal_revisions_baseline'"
          )
          .all(),
        rules: database.prepare("SELECT rule_id FROM permission_rules ORDER BY rule_id").all(),
        journal: database
          .prepare(
            "SELECT sequence, event_type FROM journal_records WHERE stream_id = 'automation:events' ORDER BY sequence"
          )
          .all(),
        tasks: database.prepare("SELECT task_id, purpose FROM scheduled_tasks").all(),
        runs: database.prepare("SELECT task_id, outcome FROM automation_runs").all(),
        jobKeys: database
          .prepare("SELECT automation_id, purpose, item_id FROM space_job_keys")
          .all(),
        fkCheck: database.prepare("PRAGMA foreign_key_check").all(),
        rejectsSpaceReviewTask,
        rejectsSpaceReviewRun,
        rejectsSpaceReviewKey
      }
    })
    expect(result).toEqual({
      droppedTables: [],
      backfills: [],
      rules: [{ rule_id: "r-keep" }],
      journal: [{ sequence: 3, event_type: "entity_changed" }],
      tasks: [{ task_id: "auto-1", purpose: "user_automation" }],
      runs: [{ task_id: "auto-1", outcome: "finished" }],
      jobKeys: [{ automation_id: "task:task-1", purpose: "task_execution", item_id: "task-1" }],
      fkCheck: [],
      rejectsSpaceReviewTask: true,
      rejectsSpaceReviewRun: true,
      rejectsSpaceReviewKey: true
    })
  })

  it("migration 229 re-arms block_loop-stranded external tasks, deletes block_loop events, and drops block_count columns", () => {
    const upTo228 = migrations.filter((migration) => migration.version <= 228)
    const migration229 = migrations.filter((migration) => migration.version === 229)
    const at = "2026-12-09T02:57:36.262Z"
    const result = withDatabase((database) => {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, upTo228)
      database.exec(`INSERT INTO spaces (space_id, space_ref, name, name_key, instructions, created_at, updated_at)
        VALUES ('space-1', 'ops~111111', 'Ops', 'ops', '', '${at}', '${at}')`)
      database.exec(`INSERT INTO space_tasks (
          item_id, task_ref, space_id, stable_key, text, status, owner, runs_in,
          blocked, waiting_on, next_attempt_at, created_at, updated_at, block_count, last_block_reason
        ) VALUES
          ('task-stranded', 'stranded~111111', 'space-1', 'stranded', 'AWS bill', 'open', 'worker', 'background',
           1, 'external', NULL, '${at}', '${at}', 10, 'external'),
          ('task-manual', 'manual~222222', 'space-1', 'manual', 'Waiting on user', 'open', 'worker', 'background',
           1, 'you', NULL, '${at}', '${at}', 1, 'you'),
          ('task-unscheduled', 'unscheduled~333333', 'space-1', 'unscheduled', 'External without loop', 'open', 'worker', 'background',
           1, 'external', NULL, '${at}', '${at}', 1, 'external'),
          ('task-recovered', 'recovered~444444', 'space-1', 'recovered', 'Had old loop then new wait', 'open', 'worker', 'background',
           1, 'external', NULL, '${at}', '${at}', 4, 'external')`)
      database.exec(`INSERT INTO space_task_events (space_id, item_id, event_type, summary, created_at)
        VALUES
          ('space-1', 'task-stranded', 'blocked', 'Wait for AWS Billing reply', '${at}'),
          ('space-1', 'task-stranded', 'block_loop', 'external', '${at}'),
          ('space-1', 'task-manual', 'blocked', 'Need user choice', '${at}'),
          ('space-1', 'task-recovered', 'block_loop', 'external', '${at}'),
          ('space-1', 'task-recovered', 'unblocked', 'Resumed', '${at}'),
          ('space-1', 'task-recovered', 'blocked', 'New deliberate wait without check', '${at}')`)
      runMigrations(database, { kind: "pending", from: 228 }, migration229)
      const cols = database
        .prepare("PRAGMA table_info(space_tasks)")
        .all()
        .map((row) => String(row.name))
        .filter((name) => name === "block_count" || name === "last_block_reason")
      const tasks = database
        .prepare(
          `SELECT item_id, next_attempt_at IS NOT NULL AS rearmed
           FROM space_tasks ORDER BY item_id`
        )
        .all()
      const events = database
        .prepare("SELECT item_id, event_type, summary FROM space_task_events ORDER BY event_id")
        .all()
      return { cols, tasks, events }
    })
    expect(result).toEqual({
      cols: [],
      tasks: [
        { item_id: "task-manual", rearmed: 0 },
        { item_id: "task-recovered", rearmed: 0 },
        { item_id: "task-stranded", rearmed: 1 },
        { item_id: "task-unscheduled", rearmed: 0 }
      ],
      events: [
        { item_id: "task-stranded", event_type: "blocked", summary: "Wait for AWS Billing reply" },
        { item_id: "task-manual", event_type: "blocked", summary: "Need user choice" },
        { item_id: "task-recovered", event_type: "unblocked", summary: "Resumed" },
        {
          item_id: "task-recovered",
          event_type: "blocked",
          summary: "New deliberate wait without check"
        }
      ]
    })
  })

  it("migration 237 cancels open and deferred legacy prep tasks, normalizes work_mode, and never fabricates resolutions on closed questions", () => {
    createBaseline()
    const upTo236 = migrations.filter((m) => m.version < 237)
    const migration237 = migrations.filter((m) => m.version === 237)
    const at = "2026-12-10T00:00:00.000Z"
    const result = withDatabase((database) => {
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, upTo236)
      database.exec(`INSERT INTO spaces (space_id, space_ref, name, name_key, instructions, created_at, updated_at)
        VALUES ('space-prep', 'lab~111111', 'Lab', 'lab', '', '${at}', '${at}')`)
      database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, space_id)
        VALUES ('sess-prep', 'chat~111111', '${at}', '${at}', 'space-prep')`)
      database.exec(`INSERT INTO space_tasks (
          item_id, task_ref, space_id, stable_key, text, status, owner, runs_in, work_mode,
          blocked, waiting_on, created_at, updated_at
        ) VALUES
          ('task-prep-open', 'prep-open~1', 'space-prep', 'prep-open', 'Legacy open prep', 'open', 'worker', 'background', 'prep',
           1, 'you', '${at}', '${at}'),
          ('task-prep-deferred', 'prep-def~2', 'space-prep', 'prep-def', 'Legacy deferred prep', 'deferred', 'worker', 'background', 'prep',
           0, NULL, '${at}', '${at}'),
          ('task-full-open', 'full-open~3', 'space-prep', 'full-open', 'Real Act task', 'open', 'worker', 'background', 'full',
           0, NULL, '${at}', '${at}')`)
      database.exec(`INSERT INTO chat_runs (
          run_id, session_id, client_id, assistant_message_id, status, started_at, updated_at, ended_at, metadata_json
        ) VALUES (
          'run-prep-1', 'sess-prep', 'client-1', 'msg-prep-1', 'completed', '${at}', '${at}', '${at}',
          '{"run_context":{"task":{"item_id":"task-prep-open","generation":1}}}'
        )`)
      database.exec(`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, created_at, closed_at, resolution)
        VALUES
          ('q-already-closed', 'run-prep-1', 'tc-1', '{"prompt":"Old closed","choices":[]}', '${at}', '${at}', NULL),
          ('q-still-open', 'run-prep-1', 'tc-2', '{"prompt":"Still open","choices":[]}', '${at}', NULL, NULL)`)
      database.exec(`INSERT INTO run_question_timers (question_id, expires_at, seconds, status)
        VALUES ('q-still-open', '2026-12-10T01:00:00.000Z', 180, 'pending')`)
      runMigrations(database, { kind: "pending", from: 236 }, migration237)
      const tasks = database
        .prepare("SELECT item_id, status, work_mode, generation FROM space_tasks ORDER BY item_id")
        .all()
      const questions = database
        .prepare(
          "SELECT question_id, closed_at IS NOT NULL AS closed, resolution FROM run_questions ORDER BY question_id"
        )
        .all()
      const timers = database
        .prepare("SELECT question_id, status FROM run_question_timers ORDER BY question_id")
        .all()
      return { tasks, questions, timers }
    })
    expect(result).toEqual({
      tasks: [
        { item_id: "task-full-open", status: "open", work_mode: "full", generation: 0 },
        { item_id: "task-prep-deferred", status: "cancelled", work_mode: "full", generation: 1 },
        { item_id: "task-prep-open", status: "cancelled", work_mode: "full", generation: 1 }
      ],
      questions: [
        { question_id: "q-already-closed", closed: 1, resolution: null },
        { question_id: "q-still-open", closed: 1, resolution: null }
      ],
      timers: [{ question_id: "q-still-open", status: "cancelled" }]
    })
  })

  it("migration 240 detaches compiled child rules and keeps the strictest decision on collision", () => {
    createBaseline()
    const upTo239 = migrations.filter((m) => m.version < 240)
    const migration240 = migrations.filter((m) => m.version === 240)
    const at = "2026-12-16T00:00:00.000Z"
    const rows = withDatabase((database) => {
      runMigrations(database, { kind: "pending", from: BASELINE_VERSION }, upTo239)
      database.exec(`INSERT INTO permission_rules
        (rule_id, list_kind, subject_kind, tool_name, words, decision, source_kind, created_at, from_rule_id)
        VALUES
          ('r-words', 'global', 'words', NULL, 'no browser', 'never', 'settings', '${at}', NULL),
          ('r-own', 'global', 'tool', 'browser_act', NULL, 'ask', 'settings', '${at}', NULL),
          ('r-dup', 'global', 'tool', 'browser_act', NULL, 'never', 'settings', '${at}', 'r-words'),
          ('r-unique', 'global', 'tool', 'browser_upload', NULL, 'never', 'settings', '${at}', 'r-words')`)
      runMigrations(database, { kind: "pending", from: 239 }, migration240)
      return database
        .prepare("SELECT rule_id, decision, from_rule_id FROM permission_rules ORDER BY rule_id")
        .all()
    })
    expect(rows).toEqual([
      { rule_id: "r-dup", decision: "never", from_rule_id: null },
      { rule_id: "r-unique", decision: "never", from_rule_id: null },
      { rule_id: "r-words", decision: "never", from_rule_id: null }
    ])
  })
})
