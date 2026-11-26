import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { DatabaseSync } from "node:sqlite"
import { describe, expect, it } from "vitest"
import { RunPolicySchema } from "../src/execution/policy.js"
import { baselineStatements } from "../src/persistence/migrations/0001_baseline.js"
import { retireSpaceReview } from "../src/persistence/migrations/0207_retire_space_review.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import {
  buildReferenceSchemaManifest,
  readSchemaManifest,
  schemaIdentity
} from "../src/persistence/schema/manifest.js"
import { askerOf, workOf } from "../src/persistence/sqlite/run-approvals.js"
import { readRunAuthority, storedAuthority } from "../src/persistence/sqlite/run-authority.js"
import { addressOfRun, RUN_RECORD } from "../src/persistence/sqlite/run-destination.js"
import { backgroundUsage } from "../src/persistence/sqlite/usage-background.js"
import { withTempDatabase } from "./fixtures/temp-database.js"

const AT = "2026-11-26T10:00:00.000Z"

const LEGACY_SPACE_RUN_METADATA = JSON.stringify({
  turn_id: "turn-legacy",
  automation: { task_id: "space:space-a", name: "Space review" },
  run_context: {
    origin: { kind: "space", space_id: "space-a", occurrence_id: "occ-legacy" },
    task: null
  },
  run_policy: {
    budget_id: "budget-legacy",
    budget_generation: 0,
    execution: { mode: "worker", observe: true },
    capabilities: ["space"],
    auto_approve: true,
    google_accounts: null,
    space: { space_id: "space-a", generation: 1, inference: { enabled: true } }
  }
})

const LEGACY_SPACE_AUTHORITY = JSON.stringify({
  version: 1,
  actor: { kind: "space_review", space_id: "space-a" },
  owns: {
    session_id: "review-chat",
    space_id: "space-a",
    automation_id: "space:space-a",
    chain_depth: 0,
    task_item_id: null
  },
  reach: { capabilities: ["space"], observe: true },
  approval: { follows: { kind: "space_thread", space_id: "space-a" } },
  sandbox: { kind: "host_approved" },
  memory: { _tag: "Space", space_id: "space-a" },
  delegation: { depth: 0, chain: [] },
  unattended: true
})

const createPre207Database = (): DatabaseSync => {
  const database = new DatabaseSync(":memory:")
  for (const statement of baselineStatements) database.exec(statement)
  database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
  const before207 = migrations.filter((migration) => migration.version < retireSpaceReview.version)
  for (const step of pendingMigrationSteps(
    { kind: "pending", from: BASELINE_VERSION, bridge: undefined },
    before207
  ))
    step.run(database)
  database.exec("PRAGMA foreign_keys = ON")
  return database
}

describe("migration 0207 retire_space_review", () => {
  it("drops Space Review tables/rows, archives review chats, preserves non-review data, matches schema parity, and is idempotent", () => {
    const database = createPre207Database()
    try {
      database.exec(`
        INSERT INTO spaces (space_id, name, name_key, kind, created_at, updated_at)
        VALUES ('space-a', 'Alpha', 'alpha', 'ordinary', '${AT}', '${AT}');

        INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id, origin_automation_id, name)
        VALUES
          ('chat-keep', 'ref-chat-keep', '${AT}', '${AT}', 'chat', 'space-a', NULL, 'Main chat'),
          ('review-chat', 'ref-review-chat', '${AT}', '${AT}', 'chat', 'space-a', 'space:space-a', 'Alpha worker'),
          ('auto-chat', 'ref-auto-chat', '${AT}', '${AT}', 'channel', 'space-a', 'auto-1', 'Daily digest');

        INSERT INTO space_tasks (item_id, space_id, stable_key, text, status, owner, created_at, updated_at)
        VALUES ('task-1', 'space-a', 'ship-release', 'Ship release', 'open', 'worker', '${AT}', '${AT}');

        INSERT INTO scheduled_tasks (task_id, automation_ref, name, prompt, triggers, created_at, thread_id, purpose, owner_space_id)
        VALUES
          ('space:space-a', 'ref-space-a', 'Alpha review', 'Review', '[]', '${AT}', 'review-chat', 'space_review', 'space-a'),
          ('auto-1', 'ref-auto-1', 'Daily digest', 'Summarize', '[]', '${AT}', 'auto-chat', 'user_automation', NULL);

        INSERT INTO space_review_settings (space_id, model, context_mode, cooldown_minutes)
        VALUES ('space-a', NULL, 'continue', 5);
        INSERT INTO space_review_chats (space_id, session_id)
        VALUES ('space-a', 'review-chat');
        INSERT INTO space_chat_links (space_id, session_id, run_id, linked_at)
        VALUES ('space-a', 'chat-keep', 'run-legacy-review', '${AT}');

        INSERT INTO automation_event_queue (task_id, source, event_key, context, created_at)
        VALUES
          ('space:space-a', 'event', 'k-review', '{"scheduled_for":null,"automation_run_id":null}', '${AT}'),
          ('auto-1', 'scheduled', 'k-auto', '{"scheduled_for":null,"automation_run_id":null}', '${AT}');

        INSERT INTO automation_event_dedupe (task_id, event_key, seen_at)
        VALUES
          ('space:space-a', 'd-review', '${AT}'),
          ('auto-1', 'd-auto', '${AT}');

        INSERT INTO automation_count_state (task_id, session_id, count, updated_at)
        VALUES
          ('space:space-a', 'chat-keep', 2, '${AT}'),
          ('auto-1', 'chat-keep', 1, '${AT}');

        INSERT INTO automation_idle_state (task_id, latest_input_sequence, latest_input_at)
        VALUES
          ('space:space-a', 3, '${AT}'),
          ('auto-1', 4, '${AT}');

        INSERT INTO automation_runs (task_id, automation_ref, origin, purpose, context_mode, started_at, ended_at, status, outcome)
        VALUES
          ('space:space-a', 'ref-space-a', '{"kind":"space","space_id":"space-a","occurrence_id":"o1"}', 'space_review', 'continue', '${AT}', '${AT}', 'completed', 'finished'),
          ('space:space-a', 'ref-space-a', '{"kind":"space","space_id":"space-a","occurrence_id":"o2"}', 'space_review', 'continue', '${AT}', '${AT}', 'completed', 'skipped:space_review_gate'),
          ('auto-1', 'ref-auto-1', '{"kind":"automation","automation_id":"auto-1","occurrence_id":"o3"}', 'user_automation', 'fresh', '${AT}', '${AT}', 'completed', 'finished');

        INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, metadata_json, authority_json, assistant_message_id)
        VALUES
          ('run-legacy-review', 'review-chat', 'completed', '${AT}', '${AT}', '${AT}', '${LEGACY_SPACE_RUN_METADATA}', '${LEGACY_SPACE_AUTHORITY}', 'am-legacy'),
          ('run-normal', 'chat-keep', 'completed', '${AT}', '${AT}', '${AT}', '{"turn_id":"t1","run_context":{"origin":{"kind":"chat","session_id":"chat-keep","turn_id":"t1"},"task":null}}', NULL, 'am-normal');

        INSERT INTO space_review_checkpoints (space_id, reviewed_input, run_id, reviewed_at)
        VALUES ('space-a', '{}', 'run-legacy-review', '${AT}');

        INSERT INTO run_endings (run_id, purpose, status, detail, text, place, place_kind, occurred_at, shown, decided)
        VALUES
          ('run-legacy-review', 'space_review', 'silent', 'no_change', '', 'review-chat', 'own', '${AT}', 0, 1),
          ('run-normal', 'chat', 'finished', NULL, 'Done', 'chat-keep', 'own', '${AT}', 1, 1);

        INSERT INTO usage_daily (day, space_id, origin, session_type, model_id, kind, total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs)
        VALUES
          ('2026-11-26', 'space-a', 'automation', 'chat', 'gpt-5', 'space_review_gate', 100, 10, 0, 0, 1),
          ('2026-11-26', 'space-a', 'user', 'chat', 'gpt-5', 'chat', 500, 50, 0, 0, 1);
      `)

      retireSpaceReview.up(database)

      const readState = () => ({
        tables: database
          .prepare(
            `SELECT name FROM sqlite_schema WHERE type = 'table'
             AND name IN ('space_review_checkpoints', 'space_chat_links', 'space_review_settings', 'space_review_chats')
             ORDER BY name`
          )
          .all(),
        triggers: database
          .prepare(
            `SELECT name FROM sqlite_schema WHERE type = 'trigger' AND name = 'spaces_job_key'`
          )
          .all(),
        scheduledTasks: database
          .prepare("SELECT task_id, purpose FROM scheduled_tasks ORDER BY task_id")
          .all(),
        automationRuns: database
          .prepare("SELECT task_id, purpose, outcome FROM automation_runs ORDER BY id")
          .all(),
        queue: database
          .prepare("SELECT task_id, event_key FROM automation_event_queue ORDER BY id")
          .all(),
        dedupe: database
          .prepare("SELECT task_id, event_key FROM automation_event_dedupe ORDER BY task_id")
          .all(),
        countState: database
          .prepare("SELECT task_id FROM automation_count_state ORDER BY task_id")
          .all(),
        idleState: database
          .prepare("SELECT task_id FROM automation_idle_state ORDER BY task_id")
          .all(),
        jobKeys: database
          .prepare("SELECT automation_id, purpose FROM space_job_keys ORDER BY automation_id")
          .all(),
        endings: database.prepare("SELECT run_id, purpose FROM run_endings ORDER BY run_id").all(),
        usage: database.prepare("SELECT kind, total_tokens FROM usage_daily ORDER BY kind").all(),
        sessions: database
          .prepare(
            "SELECT session_id, archived_at IS NOT NULL AS archived FROM sessions ORDER BY session_id"
          )
          .all(),
        chatRuns: database.prepare("SELECT run_id FROM chat_runs ORDER BY run_id").all(),
        fkCheck: database.prepare("PRAGMA foreign_key_check").all()
      })

      const first = readState()
      expect(first.tables).toEqual([])
      expect(first.triggers).toEqual([])
      expect(first.scheduledTasks).toEqual([{ task_id: "auto-1", purpose: "user_automation" }])
      expect(first.automationRuns).toEqual([
        { task_id: "auto-1", purpose: "user_automation", outcome: "finished" }
      ])
      expect(first.queue).toEqual([{ task_id: "auto-1", event_key: "k-auto" }])
      expect(first.dedupe).toEqual([{ task_id: "auto-1", event_key: "d-auto" }])
      expect(first.countState).toEqual([{ task_id: "auto-1" }])
      expect(first.idleState).toEqual([{ task_id: "auto-1" }])
      expect(first.jobKeys).toEqual([{ automation_id: "task:task-1", purpose: "task_execution" }])
      expect(first.endings).toEqual([{ run_id: "run-normal", purpose: "chat" }])
      expect(first.usage).toEqual([{ kind: "chat", total_tokens: 500 }])
      expect(first.sessions).toEqual([
        { session_id: "auto-chat", archived: 0 },
        { session_id: "chat-keep", archived: 0 },
        { session_id: "review-chat", archived: 1 }
      ])
      expect(first.chatRuns).toEqual([{ run_id: "run-legacy-review" }, { run_id: "run-normal" }])
      expect(first.fkCheck).toEqual([])

      expect(() =>
        database.exec(
          `INSERT INTO usage_daily (day, space_id, origin, session_type, model_id, kind, total_tokens, output_tokens, cache_read_tokens, cache_write_tokens, runs)
           VALUES ('2026-11-26', 'space-a', 'automation', 'chat', 'gpt-5', 'space_review_gate', 1, 1, 0, 0, 1)`
        )
      ).toThrow()
      expect(() =>
        database.exec(
          `INSERT INTO run_endings (run_id, purpose, status, text, place_kind, occurred_at, shown, decided)
           VALUES ('run-legacy-review', 'space_review', 'silent', '', 'own', '${AT}', 0, 1)`
        )
      ).toThrow()

      retireSpaceReview.up(database)
      expect(readState()).toEqual(first)

      for (const step of pendingMigrationSteps(
        { kind: "pending", from: retireSpaceReview.version, bridge: undefined },
        migrations
      ))
        step.run(database)

      const migrated = new Map(
        readSchemaManifest(database).map((row) => [schemaIdentity(row), row])
      )
      const declared = new Map(
        buildReferenceSchemaManifest().map((row) => [schemaIdentity(row), row])
      )
      const differences = [...new Set([...migrated.keys(), ...declared.keys()])].filter(
        (identity) => migrated.get(identity)?.sql !== declared.get(identity)?.sql
      )
      expect(differences).toEqual([])
    } finally {
      database.close()
    }
  })

  it("decodes historical space-review chat_runs rows safely without throwing", async () => {
    expect(storedAuthority(LEGACY_SPACE_AUTHORITY)).toBeUndefined()
    expect(
      workOf(JSON.stringify({ kind: "space", space_id: "space-a", occurrence_id: "occ-1" }))
    ).toBeNull()
    expect(
      askerOf(JSON.stringify({ kind: "space", space_id: "space-a", occurrence_id: "occ-1" }))
    ).toEqual({ kind: "chat" })

    const parsedPolicy = Schema.decodeUnknownSync(RunPolicySchema)(
      JSON.parse(LEGACY_SPACE_RUN_METADATA).run_policy
    )
    expect(parsedPolicy.execution).toEqual({ mode: "worker" })

    const inspected = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`INSERT INTO spaces (space_id, name, name_key, kind, created_at, updated_at)
          VALUES ('space-a', 'Alpha', 'alpha', 'ordinary', ${AT}, ${AT})`
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id, origin_automation_id, archived_at, name)
          VALUES ('review-chat', 'ref-review-chat', ${AT}, ${AT}, 'chat', 'space-a', 'space:space-a', ${AT}, 'Alpha worker')`
        yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, metadata_json, authority_json, assistant_message_id)
          VALUES ('run-legacy-review', 'review-chat', 'completed', ${AT}, ${AT}, ${AT}, ${LEGACY_SPACE_RUN_METADATA}, ${LEGACY_SPACE_AUTHORITY}, 'am-legacy')`

        const authority = yield* readRunAuthority(sql, "run-legacy-review")
        const address = yield* addressOfRun(sql, "run-legacy-review")
        const usage = yield* backgroundUsage(
          sql,
          "2026-11-26T00:00:00.000Z",
          "2026-11-27T00:00:00.000Z"
        )
        return { authority, address, usage }
      })
    )

    expect(inspected.authority).toBeUndefined()
    expect(inspected.address?.record.kind).toBe(RUN_RECORD.corrupt)
    expect(inspected.address?.place).toEqual({
      sessionId: "review-chat",
      kind: "own",
      row: undefined
    })
    expect(inspected.usage).toEqual([
      expect.objectContaining({
        task_id: "space:space-a",
        purpose: null
      })
    ])
  })
})
