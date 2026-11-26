import { DatabaseSync } from "node:sqlite"
import { AUTOMATION_EVENTS } from "@arden-hq/protocol/automations"
import { Effect } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import { availableAutomationEvents } from "../src/automations/event-producers.js"
import { SYSTEM_HANDLERS } from "../src/automations/system.js"
import { SpaceReviewStore } from "../src/persistence/automations/space-review-store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { baselineStatements } from "../src/persistence/migrations/0001_baseline.js"
import { BASELINE_VERSION, migrations } from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { SessionLifecycleEvents } from "../src/persistence/sessions/events.js"
import { taskJobId } from "../src/persistence/space-job-id.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { recentNotices } from "../src/persistence/sqlite/notices.js"
import { recordEnding } from "../src/persistence/sqlite/run-ending.js"
import { settleRun } from "../src/persistence/sqlite/run-settle.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { freePage } from "./fixtures/free-space-page.js"
import { startJobs } from "./fixtures/job-runs.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { partialService } from "./kit.js"

const T = "2026-11-26T08:00:00.000Z"
const ENDED = "2026-11-26T08:05:00.000Z"

describe("I-10c Tell consolidation and dead weight removal", () => {
  it("emits exactly one notice and one chat delivery with zero entity_events twin when a task run finishes done", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const work = yield* WorkStore
        const chatEvents = yield* ChatEventStore
        const sessionEvents = yield* SessionLifecycleEvents
        const spaces = yield* SpaceStore

        const space = yield* spaces.create({
          name: "Reports",
          instructions: { kind: "unwritten" }
        })
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id, name)
          VALUES
            ('space-chat', 'ref-space-chat', ${T}, ${T}, 'chat', ${space.space_id}, 'Reports'),
            ('worker-job', 'ref-worker-job', ${T}, ${T}, 'channel', ${space.space_id}, 'Worker')`
        yield* sql`INSERT INTO space_conversations (space_id, session_id)
          VALUES (${space.space_id}, 'space-chat')`

        const task = yield* work.create(
          { kind: "space", spaceId: space.space_id },
          { key: "quarterly-report", text: "Write the quarterly report" }
        )

        const jobs = yield* startJobs({ [taskJobId(task.item_id)]: "worker" })
        const runId = jobs.get(taskJobId(task.item_id))
        if (runId === undefined) throw new Error("Task worker run did not start")

        const attachment = yield* work.createAttachment(
          { kind: "item", itemId: task.item_id },
          {
            name: "quarterly-report.md",
            media_type: "text/markdown",
            data: new Uint8Array(Buffer.from("# Q4 Report\nAll metrics verified."))
          },
          runId
        )

        yield* work.update(
          { kind: "item", itemId: task.item_id },
          task.updated_at,
          {
            status: "done",
            completion_result: "Quarterly report finished and saved.",
            completion_evidence: [
              {
                kind: "attachment",
                attachment_id: attachment.attachment_id,
                description: "Saved quarterly report"
              }
            ]
          },
          runId,
          "call-finish-1"
        )

        const ended = new Date(Date.now() + 60_000).toISOString()
        yield* sql`UPDATE chat_runs SET status = 'completed', updated_at = ${ended}, ended_at = ${ended}
          WHERE run_id = ${runId}`

        yield* settleRun(
          { sql, sessionEvents, chatEvents },
          {
            runId,
            terminal: { status: "completed", result: "Quarterly report finished and saved." },
            now: ended
          }
        )

        const [attempt] = yield* sql<{
          readonly id: number
          readonly chat_session_id: string | null
        }>`
          SELECT id, chat_session_id FROM automation_runs WHERE chat_run_id = ${runId} LIMIT 1`
        yield* recordEnding(
          sql,
          {
            kind: "occurrence",
            purpose: "task_execution",
            run: {
              id: attempt?.id ?? 1,
              outcome: "finished",
              endedAt: ended,
              result: "Quarterly report finished and saved.",
              error: null,
              chatRunId: runId,
              chatSessionId: attempt?.chat_session_id ?? null,
              skip: null
            }
          },
          sessionEvents
        )

        const entityRows = yield* sql<{ readonly key: string }>`
          SELECT key FROM entity_events WHERE run_id = ${runId} OR entity = 'task'`
        const notices = yield* recentNotices(sql, { since: T, limit: 10 })
        const deliveries = yield* sql<{ readonly payload: string }>`
          SELECT payload FROM automation_deliveries ORDER BY delivery_id`

        return {
          runId,
          entityRows,
          notices,
          deliveries: deliveries.map((row) => JSON.parse(row.payload) as Record<string, unknown>)
        }
      })
    )

    expect(result.entityRows).toEqual([])
    expect(result.notices).toHaveLength(1)
    expect(result.notices[0]).toMatchObject({
      key: `ending:${result.runId}`,
      record: "ending",
      status: "finished",
      shown: true,
      chatSessionId: "space-chat"
    })
    expect(result.deliveries).toHaveLength(1)
    expect(result.deliveries[0]).toMatchObject({
      kind: "update",
      sessionId: "space-chat",
      update: {
        weight: "news",
        event: "finished",
        line: "Quarterly report finished and saved."
      }
    })
  })

  it("routes AttentionVerdict.digest without an explicit chat destination via postQuietLine to the Space conversation and falls back to Main Space", async () => {
    const result = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const sessionEvents = yield* SessionLifecycleEvents
        const spaces = yield* SpaceStore

        const activeSpace = yield* spaces.create({
          name: "Active Space",
          instructions: { kind: "unwritten" }
        })
        const archivedSpace = yield* spaces.create({
          name: "Archived Space",
          instructions: { kind: "unwritten" }
        })
        yield* sql`UPDATE spaces SET archived_at = ${T} WHERE space_id = ${archivedSpace.space_id}`
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id, archived_at, name)
          VALUES
            ('archived-chat-active', 'ref-archived-active', ${T}, ${T}, 'chat', ${activeSpace.space_id}, ${T}, 'Archived active chat'),
            ('archived-chat-orphan', 'ref-archived-orphan', ${T}, ${T}, 'chat', ${archivedSpace.space_id}, ${T}, 'Archived orphan chat'),
            ('job-space', 'ref-job-space', ${T}, ${T}, 'channel', NULL, NULL, 'Job Space'),
            ('job-main', 'ref-job-main', ${T}, ${T}, 'channel', NULL, NULL, 'Job Main')`
        yield* sql`INSERT INTO scheduled_tasks (task_id, automation_ref, name, prompt, triggers, created_at, thread_id, owner_space_id, purpose)
          VALUES
            ('auto-space-digest', 'ref-auto-space', 'Space monitor', 'Check.', '[]', ${T}, 'archived-chat-active', NULL, 'user_automation'),
            ('auto-main-digest', 'ref-auto-main', 'Orphan monitor', 'Check.', '[]', ${T}, 'archived-chat-orphan', NULL, 'user_automation')`
        yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, metadata_json, assistant_message_id)
          VALUES
            ('r-space-digest', 'job-space', 'completed', ${T}, ${ENDED}, ${ENDED},
              '{"run_context":{"origin":{"kind":"automation","automation_id":"auto-space-digest","occurrence_id":"o1"},"task":null}}', 'am-s'),
            ('r-main-digest', 'job-main', 'completed', ${T}, ${ENDED}, ${ENDED},
              '{"run_context":{"origin":{"kind":"automation","automation_id":"auto-main-digest","occurrence_id":"o2"},"task":null}}', 'am-m')`

        yield* recordEnding(
          sql,
          {
            kind: "occurrence",
            purpose: "user_automation",
            run: {
              id: 1,
              outcome: "finished",
              endedAt: ENDED,
              result: "Active Space routine digest.",
              error: null,
              chatRunId: "r-space-digest",
              chatSessionId: "job-space",
              skip: null
            }
          },
          sessionEvents
        )
        yield* recordEnding(
          sql,
          {
            kind: "occurrence",
            purpose: "user_automation",
            run: {
              id: 2,
              outcome: "finished",
              endedAt: ENDED,
              result: "Main Space fallback digest.",
              error: null,
              chatRunId: "r-main-digest",
              chatSessionId: "job-main",
              skip: null
            }
          },
          sessionEvents
        )

        const [spaceConv] = yield* sql<{ readonly session_id: string }>`
          SELECT session_id FROM space_conversations WHERE space_id = ${activeSpace.space_id}`
        const [mainConv] = yield* sql<{ readonly session_id: string }>`
          SELECT conv.session_id FROM space_conversations AS conv
          JOIN spaces AS space ON space.space_id = conv.space_id
          WHERE space.kind = 'main'`
        const deliveries = yield* sql<{ readonly payload: string }>`
          SELECT payload FROM automation_deliveries ORDER BY communication_sequence`

        return {
          spaceSessionId: spaceConv?.session_id,
          mainSessionId: mainConv?.session_id,
          deliveries: deliveries.map((row) => JSON.parse(row.payload) as Record<string, unknown>)
        }
      })
    )

    expect(result.spaceSessionId).toBeDefined()
    expect(result.mainSessionId).toBeDefined()
    expect(result.deliveries).toHaveLength(2)
    expect(result.deliveries[0]).toMatchObject({
      kind: "communication",
      shown: false,
      destinationSessionId: result.spaceSessionId,
      arrival: { line: "Active Space routine digest." }
    })
    expect(result.deliveries[1]).toMatchObject({
      kind: "communication",
      shown: false,
      destinationSessionId: result.mainSessionId,
      arrival: { line: "Main Space fallback digest." }
    })
  })

  it("keeps SpaceReview.requestProposalReview working after removing the fake producer stub and catalog entry", async () => {
    expect(Object.hasOwn(AUTOMATION_EVENTS, "space.proposal_review_requested")).toBe(false)
    expect(Object.hasOwn(SYSTEM_HANDLERS, "managed_history_collection")).toBe(false)

    const events = await Effect.runPromise(
      availableAutomationEvents(
        partialService("GoogleConnections", {
          list: () => Effect.succeed({ accounts: [] })
        }),
        partialService("McpConnections", {
          snapshot: () => Effect.succeed([])
        })
      )
    )
    expect(events.some((entry) => entry.event_type === "space.proposal_review_requested")).toBe(
      false
    )

    const status = await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const spaces = yield* SpaceStore
        const review = yield* SpaceReviewStore

        const space = yield* spaces.create({
          name: "Review Space",
          instructions: { kind: "unwritten" }
        })
        yield* sql`UPDATE spaces SET inference_policy = '{"enabled":true}' WHERE space_id = ${space.space_id}`
        yield* spaces.bindPage(space.space_id, freePage("page-review", "projects/review.md"))
        yield* sql`INSERT INTO task_proposals (
            proposal_id, place, space_id, dedupe_key, stable_key, text, owner,
            capture_json, sources_json, evidence_revision_key, candidate_hash,
            revision, seq, status, created_at, updated_at
          ) VALUES (
            'prop-1', 'space', ${space.space_id}, 'dedupe-prop-1', 'check-docs', 'Check docs',
            'worker', '{"basis":"inferred","reason":"Stale"}', '[]', 'rev-1', 'hash-1',
            1, 1, 'offered', ${T}, ${T}
          )`

        yield* review.requestProposalReview({ proposalId: "prop-1", expectedRevision: 1 })
        return yield* review.proposalReviewStatus({ proposalId: "prop-1" })
      })
    )

    expect(status).toMatchObject({
      expectedRevision: 1,
      state: "queued"
    })
  })

  it("migration 0206 drops chat_compactions.rehydration_state and removes builtin-memory-storage-maintenance while keeping storage_retention", () => {
    const database = new DatabaseSync(":memory:")
    try {
      for (const statement of baselineStatements) database.exec(statement)
      database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
      const through205 = migrations.filter((migration) => migration.version <= 205)
      for (const step of pendingMigrationSteps(
        { kind: "pending", from: BASELINE_VERSION, bridge: undefined },
        through205
      ))
        step.run(database)

      database.exec(`INSERT INTO scheduled_tasks (
          task_id, automation_ref, name, prompt, triggers, created_at, purpose, handler
        ) VALUES (
          'builtin-memory-storage-maintenance', 'ref-maint', 'Memory Storage Maintenance',
          'Collect', '[]', '${T}', 'system', 'managed_history_collection'
        )`)
      database.exec(`INSERT INTO chat_compactions (
          compaction_id, session_id, boundary_seq, messages_before, messages_after,
          rehydration_state, created_at
        ) VALUES ('c-1', 's-1', 1, 10, 2, '{"legacy":true}', '${T}')`)

      for (const step of pendingMigrationSteps(
        { kind: "pending", from: 205, bridge: undefined },
        migrations
      ))
        step.run(database)

      const compactionColumns = (
        database.prepare("PRAGMA table_info(chat_compactions)").all() as Array<{ name: string }>
      ).map((column) => column.name)
      expect(compactionColumns).not.toContain("rehydration_state")

      const maintenanceRows = database
        .prepare("SELECT task_id FROM scheduled_tasks WHERE task_id = ?")
        .all("builtin-memory-storage-maintenance")
      expect(maintenanceRows).toEqual([])

      const retentionColumns = (
        database.prepare("PRAGMA table_info(storage_retention)").all() as Array<{ name: string }>
      ).map((column) => column.name)
      expect(retentionColumns).toContain("wiki_history_days")
    } finally {
      database.close()
    }
  })
})
