import { ROLE } from "@arden-hq/std/message-vocabulary"
import { existsSync } from "node:fs"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import { LATEST_SCHEMA_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps, planMigrations } from "../src/persistence/migrations/runner.js"
import { Persistence } from "../src/persistence/service.js"
import { migrateAtStartup } from "../src/persistence/sqlite/schema-init.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { transcriptSearchText } from "../src/persistence/transcript/search-text.js"
import { sqlitePersistenceLayer, withTestSqlClient } from "./fixtures/temp-database.js"

const AT = "2026-11-12T09:00:00.000Z"
const LAST_PRE_BRANCH_VERSION = 201
const PRE_BRANCH_SEARCH_VERSION = 4

const buildPreBranchDatabase = (filename: string): void => {
  const database = new DatabaseSync(filename)
  try {
    database.exec("PRAGMA journal_mode = WAL")
    database.exec("PRAGMA auto_vacuum = INCREMENTAL")
    database.exec("VACUUM")
    database.exec("BEGIN")
    for (const statement of baselineStatements) database.exec(statement)
    database.exec("PRAGMA user_version = 173")
    database.exec("COMMIT")
    const plan = planMigrations(database)
    if (plan.kind !== "pending") throw new Error("baseline is not pending")
    const known = migrations.filter((migration) => migration.version <= LAST_PRE_BRANCH_VERSION)
    for (const step of pendingMigrationSteps(plan, known)) step.run(database)
    database.exec("PRAGMA foreign_keys = ON")
    const sessions = database.prepare(
      `INSERT INTO sessions (session_id, public_ref, started_at, last_activity, name)
       VALUES (?, ?, ?, ?, ?)`
    )
    sessions.run("s-notes", "ref-notes", AT, AT, "Kettle notes")
    sessions.run("s-asker", "ref-asker", AT, AT, "Asker")
    const messages = database.prepare(
      `INSERT INTO session_messages
         (session_id, message_id, seq, role, message_json, created_at, search_text)
       VALUES (?, ?, ?, 'assistant', ?, ?, ?)`
    )
    for (const [seq, content] of [
      [1, "The kettle is descaled every month."],
      [2, "Staging ran out of disk space."],
      [3, "Nothing here"]
    ] as const) {
      const message = { message_id: `m${seq}`, role: ROLE.assistant, content, created_at: AT }
      messages.run(
        "s-notes",
        `m${seq}`,
        seq,
        JSON.stringify(message),
        AT,
        transcriptSearchText(message)
      )
    }
    expect(database.prepare("SELECT count(*) AS n FROM transcript_search_changes").get()).toEqual({
      n: 3
    })
    database.exec(`INSERT INTO permission_rules
        (rule_id, list_kind, subject_kind, tool_name, decision, source_kind, created_at)
      VALUES ('rule-1', 'global', 'tool', 'wiki_read_page', 'allow', 'settings', '${AT}')`)
    database.exec(`INSERT INTO usage_daily
        (day, session_type, kind, total_tokens, runs)
      VALUES ('2026-11-12', 'chat', 'chat', 120, 2), ('2026-11-12', 'chat', 'compaction', 30, 1)`)
    database.exec(`INSERT INTO home_presence (client_id, sequence, last_seen_at, lease_until)
      VALUES ('client-1', 4, '${AT}', '${AT}')`)
    database
      .prepare(`INSERT INTO monitor_state (namespace, state, updated_at) VALUES (?, ?, ?)`)
      .run(
        "model_endpoint_settings",
        JSON.stringify({
          search: {
            baseUrl: "http://127.0.0.1:9000/v1",
            format: "openai-embeddings",
            model: "embed",
            input: "text",
            auth: { kind: "bearer" },
            dimensions: 384,
            health: { state: "works" }
          },
          chat: []
        }),
        AT
      )
    database
      .prepare(`INSERT INTO monitor_state (namespace, state, updated_at) VALUES (?, ?, ?)`)
      .run(
        "embedding_settings",
        JSON.stringify({ modelId: null, keepIndex: false, paused: false }),
        AT
      )
  } finally {
    database.close()
  }
}

const buildPreBranchSearchFile = (filename: string): void => {
  const database = new DatabaseSync(":memory:")
  try {
    database.exec(`ATTACH DATABASE '${filename.replaceAll("'", "''")}' AS search`)
    database.exec(`CREATE TABLE search.wiki_embedding_indexes (
      index_version TEXT PRIMARY KEY,
      model_id TEXT NOT NULL,
      dimensions INTEGER NOT NULL,
      role TEXT NOT NULL UNIQUE,
      started_at TEXT NOT NULL)`)
    database.exec(`CREATE TABLE search.wiki_embedding_pages (
      index_version TEXT NOT NULL,
      page_id TEXT NOT NULL,
      page_version TEXT NOT NULL,
      PRIMARY KEY (index_version, page_id))`)
    database.exec(`CREATE TABLE search.wiki_embedding_chunks (
      index_version TEXT NOT NULL,
      page_id TEXT NOT NULL,
      chunk_index INTEGER NOT NULL,
      chunk_text TEXT NOT NULL,
      embedding BLOB NOT NULL,
      PRIMARY KEY (index_version, page_id, chunk_index))`)
    database.exec(`CREATE VIRTUAL TABLE search.session_messages_fts USING fts5(
      search_text, tokenize='unicode61 remove_diacritics 2', content='', contentless_delete=1)`)
    database.exec(`CREATE TABLE search.transcript_cursor (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      applied_sequence INTEGER NOT NULL CHECK(applied_sequence >= 0),
      source_id TEXT NOT NULL CHECK(length(source_id) = 32))`)
    database.exec(`CREATE TABLE search.transcript_rebuild (
      singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
      after_rowid INTEGER NOT NULL CHECK(after_rowid >= 0))`)
    database.exec("INSERT INTO search.session_messages_fts(rowid, search_text) VALUES (1, 'stale')")
    database.exec(
      `INSERT INTO search.wiki_embedding_indexes VALUES ('v1', 'model-a', 4, 'serving', '${AT}')`
    )
    database.exec("INSERT INTO search.wiki_embedding_pages VALUES ('v1', 'page-1', 'pv1')")
    database.exec(
      `INSERT INTO search.wiki_embedding_chunks VALUES ('v1', 'page-1', 0, 'chunk text', zeroblob(16))`
    )
    database.exec(`PRAGMA search.user_version = ${PRE_BRANCH_SEARCH_VERSION}`)
  } finally {
    database.close()
  }
}

it("opens a database and search file written before the simplification without losing data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "arden-pre-branch-"))
  try {
    const filename = join(directory, "arden.db")
    const searchFilename = join(directory, "search.sqlite")
    buildPreBranchDatabase(filename)
    buildPreBranchSearchFile(searchFilename)

    await Effect.runPromise(migrateAtStartup(filename))
    const found = await Effect.runPromise(
      Effect.gen(function* () {
        yield* Persistence
        const transcript = yield* TranscriptQueries
        const search = (query: string) =>
          transcript
            .search({ requestingSessionId: "s-asker", query, limit: 10, offset: 0 })
            .pipe(
              Effect.map((page) => page.hits.map((hit) => [hit.messageId, hit.matchCount] as const))
            )
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO session_messages
          (session_id, message_id, seq, role, message_json, created_at, search_text)
          VALUES ('s-notes', 'm4', 4, 'assistant', '{}', ${AT}, 'A fresh kettle note')`
        yield* sql`UPDATE session_messages SET search_text = 'A fresh teapot note' WHERE message_id = 'm4'`
        yield* sql`DELETE FROM session_messages WHERE message_id = 'm1'`
        yield* sql.unsafe(
          "INSERT INTO session_messages_fts(session_messages_fts, rank) VALUES ('integrity-check', 1)"
        )
        return {
          teapot: yield* search("teapot"),
          kettle: yield* search("kettle"),
          stale: yield* search("stale"),
          disk: yield* search("disk")
        }
      }).pipe(
        Effect.provide(
          sqlitePersistenceLayer({ dataDir: null, filename }).pipe(
            Layer.provide(PersistenceWriteQueue.layer),
            withTestSqlClient(filename)
          )
        )
      )
    )

    expect(found.kettle).toEqual([])
    expect(found.teapot).toEqual([["m4", 1]])
    expect(found.disk).toEqual([["m2", 1]])
    expect(found.stale).toEqual([])

    expect(existsSync(searchFilename)).toBe(false)

    const migrated = new DatabaseSync(filename, { readOnly: true })
    try {
      expect(migrated.prepare("PRAGMA user_version").get()).toEqual({
        user_version: LATEST_SCHEMA_VERSION
      })
      expect(migrated.prepare("SELECT count(*) AS n FROM session_messages").get()).toEqual({ n: 3 })
      expect(migrated.prepare("SELECT rule_id FROM permission_rules").all()).toEqual([
        { rule_id: "rule-1" }
      ])
      expect(migrated.prepare("SELECT count(*) AS n FROM permission_changes").get()).toEqual({
        n: 1
      })
      expect(migrated.prepare("SELECT sum(total_tokens) AS n FROM usage_daily").get()).toEqual({
        n: 150
      })
      expect(migrated.prepare("SELECT client_id, sequence FROM owner_presence").all()).toEqual([
        { client_id: "client-1", sequence: 4 }
      ])
      expect(
        migrated
          .prepare("SELECT state FROM monitor_state WHERE namespace = 'model_endpoint_settings'")
          .get()
      ).toEqual({ state: JSON.stringify({ chat: [] }) })
      expect(
        migrated
          .prepare("SELECT state FROM monitor_state WHERE namespace = 'embedding_settings'")
          .get()
      ).toBeUndefined()
    } finally {
      migrated.close()
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
})
