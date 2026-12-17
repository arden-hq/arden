import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer } from "effect"
import { describe, expect, it } from "vitest"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import {
  BASELINE_VERSION,
  LATEST_SCHEMA_VERSION,
  migrations
} from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { PermissionStore } from "../src/persistence/permissions/store.js"
import { SESSION_LIFECYCLE_STREAM_ID } from "../src/persistence/sessions/events.js"
import { captureStatements } from "../src/persistence/sqlite/tells/capture.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { recoveredSqlitePersistenceLayer } from "../src/runtime/persistence-layer.js"

const T0 = "2026-11-26T10:00:00.000Z"
const T1 = "2026-11-26T10:01:00.000Z"
const T2 = "2026-11-26T10:02:00.000Z"

const runUpTo = (database: DatabaseSync, from: number, maxVersion: number): void => {
  const subset = migrations.filter((migration) => migration.version <= maxVersion)
  try {
    for (const step of pendingMigrationSteps({ kind: "pending", from }, subset)) {
      step.run(database)
    }
  } finally {
    database.exec("PRAGMA foreign_keys = ON")
  }
}

const BROWSER_OPEN_CHANGE = { kind: "tool", tool: "browser_act", decision: "approve" } as const
const SEARCH_SETTLED_CHANGE = { kind: "tool", tool: "web_search", decision: "approve" } as const
const OFFER_CHOICES = [
  {
    id: "everywhere",
    principal: null,
    label: "Everywhere",
    detail: "Every chat and Automation"
  }
] as const

describe("0209 collapse_ask_side_tables migration", () => {
  it("migrates permission_offers, linked permission_rules, and focus_choices into run_questions preserving FKs, triggers, and store behavior", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-ask-side-tables-"))
    const filename = join(directory, "arden.db")
    try {
      const database = new DatabaseSync(filename)
      try {
        for (const statement of baselineStatements) database.exec(statement)
        database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
        runUpTo(database, BASELINE_VERSION, 208)

        database.exec(`INSERT INTO spaces (space_id, name, name_key, created_at, updated_at)
          VALUES ('space-1', 'Work', 'work', '${T0}', '${T0}')`)
        database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id, name)
          VALUES
            ('chat-source', 'chat~source', '${T0}', '${T0}', 'chat', 'space-1', 'Source chat'),
            ('chat-target', 'chat~target', '${T0}', '${T0}', 'chat', 'space-1', 'Target chat')`)
        database.exec(`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at, author)
          VALUES (
            'chat-source', 'msg-1', 0, '${ROLE.user}',
            '${JSON.stringify({ message_id: "msg-1", role: ROLE.user, content: "Move this thread please", turn_id: "msg-1" })}',
            '${T0}',
            'owner'
          )`)
        const runContext = JSON.stringify({
          turn_id: "msg-1",
          run_context: {
            origin: { kind: "chat", session_id: "chat-source", turn_id: "msg-1" },
            task: null
          }
        })
        database.exec(`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, metadata_json, assistant_message_id)
          VALUES ('run-1', 'chat-source', 'completed', '${T0}', '${T0}', '${T0}', '${runContext}', 'reply-1')`)

        const openOfferContent = JSON.stringify({
          prompt: "Always allow browser?",
          detail: null,
          choices: [{ id: "everywhere", label: "Everywhere", detail: "Every chat and Automation" }]
        })
        const focusContent = JSON.stringify({
          prompt: "Continue in Target chat?",
          detail: null,
          choices: [
            { id: "continue_here", label: "Continue here" },
            { id: "open_target", label: "Open Target chat" }
          ]
        })
        database.exec(`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, resolution, closed_at, created_at)
          VALUES
            ('q-offer-open', 'run-1', 'tc-offer-open', '${openOfferContent}', NULL, NULL, '${T0}'),
            ('q-offer-settled', 'run-1', 'tc-offer-settled', '${openOfferContent}',
              '{"client_id":"c-settled","answer":{"kind":"choice","choice_id":"everywhere"},"resolved_at":"${T1}"}', NULL, '${T0}'),
            ('q-focus-open', 'run-1', 'tc-focus-open', '${focusContent}', NULL, NULL, '${T0}'),
            ('q-focus-moved', 'run-1', 'tc-focus-moved', '${focusContent}',
              '{"client_id":"c-moved","answer":{"kind":"choice","choice_id":"open_target"},"resolved_at":"${T1}"}', NULL, '${T0}'),
            ('q-focus-back', 'run-1', 'tc-focus-back', '${focusContent}',
              '{"client_id":"c-back","answer":{"kind":"choice","choice_id":"open_target"},"resolved_at":"${T1}"}', NULL, '${T0}')`)

        database.exec(`INSERT INTO permission_offers (
            question_id, session_id, tool_name, server_name, change_json, source_kind,
            source_message_id, choices_json, decision, created_at, settled_at
          ) VALUES
            ('q-offer-open', 'chat-source', 'browser_act', NULL, '${JSON.stringify(BROWSER_OPEN_CHANGE)}',
              'message', 'msg-1', '${JSON.stringify(OFFER_CHOICES)}', NULL, '${T0}', NULL),
            ('q-offer-settled', 'chat-source', 'web_search', NULL, '${JSON.stringify(SEARCH_SETTLED_CHANGE)}',
              'message', 'msg-1', '${JSON.stringify(OFFER_CHOICES)}', 'everywhere', '${T0}', '${T1}'),
            ('q-offer-orphan', 'chat-source', 'file_read', NULL, '{"kind":"tool","tool":"file_read","decision":"approve"}',
              'message', 'msg-1', '${JSON.stringify(OFFER_CHOICES)}', 'everywhere', '${T0}', '${T1}')`)

        database.exec(`INSERT INTO permission_rules (
            rule_id, list_kind, subject_kind, tool_name, decision, source_kind, source_question_id, created_at
          ) VALUES
            ('rule-linked', 'global', 'tool', 'web_search', 'allow', 'offer', 'q-offer-settled', '${T1}'),
            ('rule-orphan', 'global', 'tool', 'file_read', 'allow', 'offer', 'q-offer-orphan', '${T1}')`)

        const existingTarget = JSON.stringify({
          kind: "existing",
          session_id: "chat-target",
          session_ref: "chat~target",
          label: "Target chat"
        })
        const capturePolicy = JSON.stringify({
          origin: "chat",
          task_item_id: null,
          task_generation: null
        })
        database.exec(`INSERT INTO focus_choices (
            choice_id, question_id, source_session_id, space_id, revision,
            target_json, capture_policy_json, status, decision, result_session_id,
            settlement_client_id, created_at, updated_at, settled_at,
            target_session_id, transition, transitioned_at
          ) VALUES
            ('fc-open', 'q-focus-open', 'chat-source', 'space-1', 0,
              '${existingTarget}', '${capturePolicy}', 'offered', NULL, NULL,
              NULL, '${T0}', '${T0}', NULL, NULL, NULL, NULL),
            ('fc-moved', 'q-focus-moved', 'chat-source', 'space-1', 1,
              '${existingTarget}', '${capturePolicy}', 'settled', 'open_target', 'chat-target',
              'c-moved', '${T0}', '${T1}', '${T1}', 'chat-target', 'moved', '${T1}'),
            ('fc-back', 'q-focus-back', 'chat-source', 'space-1', 2,
              '${existingTarget}', '${capturePolicy}', 'settled', 'continue_here', 'chat-source',
              'c-back-2', '${T0}', '${T2}', '${T1}', 'chat-target', 'brought_back', '${T2}')`)

        runUpTo(database, 208, 209)

        expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([])
        expect(
          database
            .prepare(
              "SELECT name FROM sqlite_schema WHERE type = 'table' AND name IN ('permission_offers', 'focus_choices')"
            )
            .all()
        ).toEqual([])
        expect(
          database
            .prepare(
              `SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN (
                'idx_run_questions_focus_space',
                'idx_run_questions_focus_source',
                'idx_run_questions_permission_offer_session'
              ) ORDER BY name`
            )
            .all()
        ).toEqual([
          { name: "idx_run_questions_focus_source" },
          { name: "idx_run_questions_focus_space" },
          { name: "idx_run_questions_permission_offer_session" }
        ])

        expect(
          database
            .prepare("SELECT rule_id, source_question_id FROM permission_rules ORDER BY rule_id")
            .all()
        ).toEqual([
          { rule_id: "rule-linked", source_question_id: "q-offer-settled" },
          { rule_id: "rule-orphan", source_question_id: null }
        ])

        expect(() =>
          database.exec(
            `UPDATE run_questions SET focus_choice_json = '{"choice_id":"bad"}' WHERE question_id = 'q-offer-open'`
          )
        ).toThrow()

        database.exec(
          `UPDATE permission_rules SET decision = 'never' WHERE rule_id = 'rule-linked'`
        )
        expect(
          database
            .prepare(
              `SELECT action, source_question_id, source_session_id, previous_mode, next_mode
               FROM permission_changes
               WHERE permission_id = 'rule-linked' AND action = 'changed'`
            )
            .all()
        ).toEqual([
          {
            action: "changed",
            source_question_id: "q-offer-settled",
            source_session_id: "chat-source",
            previous_mode: "allow",
            next_mode: "never"
          }
        ])

        runUpTo(database, 209, LATEST_SCHEMA_VERSION)
        for (const statement of captureStatements) database.exec(statement)
      } finally {
        database.close()
      }

      const verified = await Effect.runPromise(
        Effect.gen(function* () {
          const permissions = yield* PermissionStore
          const work = yield* WorkStore

          const openHistory = yield* permissions.offerHistory("run-1", BROWSER_OPEN_CHANGE)
          const settledHistory = yield* permissions.offerHistory("run-1", SEARCH_SETTLED_CHANGE)

          const answeredOffer = yield* work.resolveQuestion({
            questionId: "q-offer-open",
            input: {
              client_id: "resolve-offer-1",
              answer: { kind: "choice", choice_id: "everywhere" }
            }
          })
          const offerAfter = yield* permissions.offerHistory("run-1", BROWSER_OPEN_CHANGE)

          return {
            openHistory,
            settledHistory,
            answeredOffer,
            offerAfter
          }
        }).pipe(
          Effect.provide(
            recoveredSqlitePersistenceLayer({ dataDir: null, filename }).pipe(
              Layer.provide(PersistenceWriteQueue.layer)
            )
          )
        )
      )

      const readonlyDb = new DatabaseSync(filename, { readOnly: true })
      let remainingQuestions: ReadonlyArray<Record<string, unknown>>
      let focusIndexes: ReadonlyArray<Record<string, unknown>>
      let columns: ReadonlyArray<Record<string, unknown>>
      let permissionChanges: ReadonlyArray<Record<string, unknown>>
      try {
        expect(readonlyDb.prepare("PRAGMA foreign_key_check").all()).toEqual([])
        remainingQuestions = readonlyDb
          .prepare("SELECT question_id FROM run_questions ORDER BY question_id")
          .all()
        focusIndexes = readonlyDb
          .prepare(
            `SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN (
              'idx_run_questions_focus_space',
              'idx_run_questions_focus_source'
            )`
          )
          .all()
        columns = readonlyDb
          .prepare(
            "SELECT name FROM pragma_table_info('run_questions') WHERE name = 'focus_choice_json'"
          )
          .all()
        permissionChanges = readonlyDb
          .prepare(
            "SELECT action, source_question_id, source_session_id, next_mode FROM permission_changes WHERE source_question_id = 'q-offer-open' ORDER BY change_id"
          )
          .all()
      } finally {
        readonlyDb.close()
      }

      expect(verified.openHistory).toEqual({ approvals: 0, offer: "open" })
      expect(verified.settledHistory).toEqual({ approvals: 0, offer: "saved" })
      expect(verified.answeredOffer.permission_offer).toEqual({
        tool_name: "browser_act",
        saved_in: { kind: "everywhere" }
      })
      expect(verified.offerAfter).toEqual({ approvals: 0, offer: "saved" })
      expect(permissionChanges).toContainEqual(
        expect.objectContaining({
          action: "granted",
          source_question_id: "q-offer-open",
          source_session_id: "chat-source",
          next_mode: "allow"
        })
      )
      expect(remainingQuestions).toEqual([
        { question_id: "q-offer-open" },
        { question_id: "q-offer-settled" }
      ])
      expect(focusIndexes).toEqual([])
      expect(columns).toEqual([])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it("0238 retires focus-choice questions, deliveries, events, and thread_bring_back rules while preserving ordinary questions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-retire-focus-choices-"))
    const filename = join(directory, "arden.db")
    try {
      const database = new DatabaseSync(filename)
      try {
        for (const statement of baselineStatements) database.exec(statement)
        database.exec(`PRAGMA user_version = ${BASELINE_VERSION}`)
        runUpTo(database, BASELINE_VERSION, 237)

        database.exec(`INSERT INTO spaces (space_id, name, name_key, created_at, updated_at)
          VALUES ('space-1', 'Work', 'work', '${T0}', '${T0}')`)
        database.exec(`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id, name)
          VALUES
            ('chat-source', 'chat~source', '${T0}', '${T0}', 'chat', 'space-1', 'Source chat'),
            ('chat-target', 'chat~target', '${T0}', '${T0}', 'chat', 'space-1', 'Target chat')`)
        const runContext = JSON.stringify({
          turn_id: "msg-1",
          run_context: {
            origin: { kind: "chat", session_id: "chat-source", turn_id: "msg-1" },
            task: null
          }
        })
        database.exec(`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at, ended_at, metadata_json, assistant_message_id)
          VALUES ('run-1', 'chat-source', 'completed', '${T0}', '${T0}', '${T0}', '${runContext}', 'reply-1')`)

        const ordinaryContent = JSON.stringify({
          prompt: "Ship today?",
          detail: null,
          choices: [{ id: "yes", label: "Yes" }]
        })
        const focusContent = JSON.stringify({
          prompt: "Continue in Target chat?",
          detail: null,
          choices: [
            { id: "continue_here", label: "Continue here" },
            { id: "open_target", label: "Open Target chat" }
          ]
        })
        const focusJson = JSON.stringify({
          choice_id: "fc-1",
          source_session_id: "chat-source",
          space_id: "space-1",
          revision: 0,
          target: {
            kind: "existing",
            session_id: "chat-target",
            session_ref: "chat~target",
            label: "Target chat"
          },
          capture_policy: { origin: "chat", task_item_id: null, task_generation: null },
          status: "offered",
          decision: null,
          result_session_id: null,
          settlement_client_id: null,
          created_at: T0,
          updated_at: T0,
          settled_at: null,
          target_session_id: null,
          transition: null,
          transitioned_at: null
        })
        const bringBackOfferJson = JSON.stringify({
          session_id: "chat-source",
          tool_name: "thread_bring_back",
          server_name: null,
          change: { kind: "tool", tool: "thread_bring_back", decision: "approve" },
          source_kind: "message",
          source_message_id: "msg-1",
          choices: OFFER_CHOICES,
          decision: null,
          created_at: T0,
          settled_at: null
        })
        database.exec(`INSERT INTO run_questions (question_id, run_id, tool_call_id, content, focus_choice_json, permission_offer_json, created_at)
          VALUES
            ('q-ordinary', 'run-1', 'tc-ordinary', '${ordinaryContent}', NULL, NULL, '${T0}'),
            ('q-focus', 'run-1', 'tc-focus', '${focusContent}', '${focusJson}', NULL, '${T0}'),
            ('q-bring-back-offer', 'run-1', 'tc-bring-back-offer', '${ordinaryContent}', NULL, '${bringBackOfferJson}', '${T0}')`)
        const threadDeliveryId = "a".repeat(64)
        const answerDeliveryId = "b".repeat(64)
        database.exec(`INSERT INTO automation_deliveries (delivery_id, task_id, subject, body, payload, status, created_at, destinations)
          VALUES
            ('${threadDeliveryId}', NULL, 'Thread', 'Move', '{"kind":"thread","sessionId":"chat-target","questionId":"q-focus","runIds":["run-1"]}', 'pending', '${T0}', '[]'),
            ('${answerDeliveryId}', NULL, 'Answer', 'Yes', '{"kind":"answer","sessionId":"chat-source","questionId":"q-ordinary","runIds":["run-1"]}', 'pending', '${T0}', '[]')`)
        database.exec(`INSERT INTO delivery_incidents (incident_id, delivery_id, code, summary, source_run_id, created_at)
          VALUES ('inc-thread', '${threadDeliveryId}', 'delivery.unroutable', 'Unroutable thread', 'run-1', '${T0}')`)
        database.exec(`INSERT INTO journal_streams (stream_id, head_sequence, retained_from_sequence)
          VALUES ('${SESSION_LIFECYCLE_STREAM_ID}', 2, 1)`)
        database.exec(`INSERT INTO journal_records (stream_id, sequence, event_type, data_json, attributes_json, created_at)
          VALUES
            ('${SESSION_LIFECYCLE_STREAM_ID}', 1, 'focus_choice_changed', '{"type":"focus_choice_changed"}', '{}', '${T0}'),
            ('${SESSION_LIFECYCLE_STREAM_ID}', 2, 'question_changed', '{"type":"question_changed"}', '{}', '${T0}')`)
        database.exec(`INSERT INTO permission_rules (rule_id, list_kind, subject_kind, tool_name, decision, source_kind, source_question_id, created_at)
          VALUES
            ('rule-bring-back', 'global', 'tool', 'thread_bring_back', 'allow', 'settings', NULL, '${T0}'),
            ('rule-keep', 'global', 'tool', 'web_search', 'allow', 'offer', 'q-focus', '${T0}')`)

        runUpTo(database, 237, 238)

        expect(database.prepare("PRAGMA foreign_key_check").all()).toEqual([])
        expect(
          database
            .prepare(
              "SELECT question_id, closed_at IS NOT NULL AS closed FROM run_questions ORDER BY question_id"
            )
            .all()
        ).toEqual([
          { question_id: "q-bring-back-offer", closed: 1 },
          { question_id: "q-ordinary", closed: 0 }
        ])
        expect(
          database
            .prepare("SELECT delivery_id FROM automation_deliveries ORDER BY delivery_id")
            .all()
        ).toEqual([{ delivery_id: answerDeliveryId }])
        expect(
          database
            .prepare("SELECT delivery_id FROM automation_delivery_runs ORDER BY delivery_id")
            .all()
        ).toEqual([{ delivery_id: answerDeliveryId }])
        expect(database.prepare("SELECT incident_id FROM delivery_incidents").all()).toEqual([])
        expect(
          database
            .prepare("SELECT event_type FROM journal_records WHERE stream_id = ? ORDER BY sequence")
            .all(SESSION_LIFECYCLE_STREAM_ID)
        ).toEqual([{ event_type: "question_changed" }])
        expect(
          database
            .prepare("SELECT rule_id, source_question_id FROM permission_rules ORDER BY rule_id")
            .all()
        ).toEqual([{ rule_id: "rule-keep", source_question_id: null }])
      } finally {
        database.close()
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
