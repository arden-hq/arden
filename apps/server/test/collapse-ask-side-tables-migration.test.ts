import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { focusChoiceRoutes } from "@arden-hq/protocol/sessions/focus-choices"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer } from "effect"
import { HttpRouter, HttpServer } from "effect/unstable/http"
import { describe, expect, it } from "vitest"
import { focusChoiceRoutes as focusChoiceHttpRoutes } from "../src/http/routes/spaces.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { FocusChoiceStore } from "../src/persistence/focus-choices/store.js"
import { baselineStatements } from "../src/persistence/migrations/0173_baseline.js"
import {
  BASELINE_VERSION,
  LATEST_SCHEMA_VERSION,
  migrations
} from "../src/persistence/migrations/index.js"
import { pendingMigrationSteps } from "../src/persistence/migrations/runner.js"
import { AuthorityHistoryStore } from "../src/persistence/permissions/history.js"
import { PermissionStore } from "../src/persistence/permissions/store.js"
import { namedPublicRef } from "../src/persistence/public-ref.js"
import { SESSION_LIFECYCLE_STREAM_ID } from "../src/persistence/sessions/events.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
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
        database.exec(`INSERT INTO session_messages (session_id, message_id, seq, role, message_json, created_at)
          VALUES (
            'chat-source', 'msg-1', 0, '${ROLE.user}',
            '${JSON.stringify({ message_id: "msg-1", role: ROLE.user, content: "Move this thread please", turn_id: "msg-1" })}',
            '${T0}'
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
          const history = yield* AuthorityHistoryStore
          const focusChoices = yield* FocusChoiceStore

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
          const permissionChanges = (yield* history.permissionChanges({})).entries.filter(
            (entry) => entry.source_question_id === "q-offer-open"
          )

          const openChoice = yield* focusChoices.get("space-1", "q-focus-open")
          const threadsBefore = yield* focusChoices.threads("chat-source")
          const resolvedChoice = yield* focusChoices.resolve("space-1", "q-focus-open", {
            client_id: "resolve-focus-1",
            expected_revision: 0,
            decision: "open_target"
          })
          yield* focusChoices.bringBack({
            threadRef: namedPublicRef("Target chat", "q-focus-moved"),
            sessionId: "chat-source",
            clientId: "bring-back-older"
          })
          const stillMoved = yield* focusChoices.get("space-1", "q-focus-open")
          const olderBack = yield* focusChoices.get("space-1", "q-focus-moved")
          yield* focusChoices.bringBack({
            threadRef: namedPublicRef("Target chat", "q-focus-open"),
            sessionId: "chat-source",
            clientId: "bring-back-1"
          })
          const broughtBack = yield* focusChoices.get("space-1", "q-focus-open")

          return {
            openHistory,
            settledHistory,
            answeredOffer,
            offerAfter,
            permissionChanges,
            openChoice,
            threadsBefore,
            stillMoved,
            olderBack,
            resolvedChoice,
            broughtBack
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
      let focusEvents: ReadonlyArray<Record<string, unknown>>
      try {
        focusEvents = readonlyDb
          .prepare(
            `SELECT data_json FROM journal_records
             WHERE stream_id = ? AND event_type = 'focus_choice_changed'
             ORDER BY sequence`
          )
          .all(SESSION_LIFECYCLE_STREAM_ID)
          .map((row) => JSON.parse(String(row.data_json)) as Record<string, unknown>)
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
      expect(verified.permissionChanges).toContainEqual(
        expect.objectContaining({
          action: "granted",
          source_question_id: "q-offer-open",
          source_session_id: "chat-source",
          next_mode: "allow"
        })
      )
      expect(verified.openChoice).toMatchObject({
        choice_id: "fc-open",
        question_id: "q-focus-open",
        status: "offered",
        revision: 0
      })
      expect(verified.threadsBefore.map((t) => [t.target.ref, t.location, t.transition])).toEqual([
        ["chat~target", "source", "brought_back"],
        ["chat~target", "target", "moved"]
      ])
      expect(verified.resolvedChoice).toMatchObject({
        session_ref: "chat~target",
        created: false,
        choice: {
          question_id: "q-focus-open",
          status: "settled",
          decision: "open_target",
          revision: 1
        }
      })
      expect(verified.stillMoved).toMatchObject({ status: "settled", decision: "open_target" })
      expect(verified.olderBack).toMatchObject({ status: "settled", decision: "continue_here" })
      expect(verified.broughtBack).toMatchObject({
        question_id: "q-focus-open",
        status: "settled",
        decision: "continue_here",
        revision: 2
      })
      expect(focusEvents).toEqual([
        {
          type: "focus_choice_changed",
          space_id: "space-1",
          question_id: "q-focus-open",
          revision: 1,
          status: "settled"
        },
        {
          type: "focus_choice_changed",
          space_id: "space-1",
          question_id: "q-focus-moved",
          revision: 2,
          status: "settled"
        },
        {
          type: "focus_choice_changed",
          space_id: "space-1",
          question_id: "q-focus-open",
          revision: 2,
          status: "settled"
        }
      ])
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })

  it("preserves HTTP /spaces/:spaceId/focus-choices/* contracts and emits focus_choice_changed on create and resolve", async () => {
    const directory = await mkdtemp(join(tmpdir(), "arden-focus-http-"))
    const filename = join(directory, "arden.db")
    try {
      const seeded = await Effect.runPromise(
        Effect.gen(function* () {
          const space = yield* (yield* SpaceStore).create({
            name: "Product",
            instructions: { kind: "unwritten" }
          })
          const source = yield* (yield* SessionStore).create({
            name: "Source",
            spaceId: space.space_id
          })
          const target = yield* (yield* SessionStore).create({
            name: "Target",
            spaceId: space.space_id
          })
          const sessions = yield* (yield* SessionStore).list({ spaceId: space.space_id })
          const targetSession = sessions.find((entry) => entry.sessionId === target.sessionId)
          if (targetSession === undefined) return yield* Effect.die("Expected Target session")
          const started = yield* (yield* ChatWriteStore).start({
            sessionId: source.sessionId,
            clientId: "msg-start",
            requestHash: "msg-start",
            assistantMessageId: "reply-start",
            message: {
              message_id: "msg-start",
              client_id: "msg-start",
              role: ROLE.user,
              content: "Let us split this into Target",
              created_at: T0
            }
          })
          if (started._tag !== "Started") return yield* Effect.die("Expected a started Run")
          const question = yield* (yield* WorkStore).askQuestion({
            runId: started.runId,
            toolCallId: "focus-ask-1",
            content: {
              prompt: "Move this thread to Target?",
              detail: null,
              choices: [
                { id: "continue_here", label: "Continue here" },
                { id: "open_target", label: "Open target" }
              ]
            },
            focusTarget: { kind: "existing", session_ref: targetSession.publicRef }
          })
          return {
            spaceId: space.space_id,
            questionId: question.question_id,
            targetRef: targetSession.publicRef
          }
        }).pipe(
          Effect.provide(
            recoveredSqlitePersistenceLayer({ dataDir: null, filename }).pipe(
              Layer.provide(PersistenceWriteQueue.layer)
            )
          )
        )
      )

      const persistence = recoveredSqlitePersistenceLayer({ dataDir: null, filename }).pipe(
        Layer.provide(PersistenceWriteQueue.layer)
      )
      const app = focusChoiceHttpRoutes.layer.pipe(
        Layer.provide(persistence),
        Layer.provide(HttpServer.layerServices)
      )

      const { fetchedStatus, fetchedBody, resolvedStatus, resolvedBody } = await Effect.runPromise(
        Effect.acquireUseRelease(
          Effect.sync(() => HttpRouter.toWebHandler(app, { disableLogger: true })),
          ({ handler }) =>
            Effect.promise(async () => {
              const fetched = await handler(
                new Request(
                  `http://localhost${focusChoiceRoutes.item(seeded.spaceId, seeded.questionId)}`
                )
              )
              const fetchedBody: unknown = await fetched.json()
              const resolved = await handler(
                new Request(
                  `http://localhost${focusChoiceRoutes.resolve(seeded.spaceId, seeded.questionId)}`,
                  {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                      client_id: "http-resolve-1",
                      expected_revision: 0,
                      decision: "open_target"
                    })
                  }
                )
              )
              const resolvedBody: unknown = await resolved.json()
              return {
                fetchedStatus: fetched.status,
                fetchedBody,
                resolvedStatus: resolved.status,
                resolvedBody
              }
            }),
          ({ dispose }) => Effect.promise(() => dispose())
        )
      )
      expect(fetchedStatus).toBe(200)
      expect(fetchedBody).toMatchObject({
        question_id: seeded.questionId,
        space_id: seeded.spaceId,
        revision: 0,
        status: "offered",
        target: { kind: "existing", session_ref: seeded.targetRef, label: "Target" }
      })
      expect(resolvedStatus).toBe(200)
      expect(resolvedBody).toMatchObject({
        session_ref: seeded.targetRef,
        created: false,
        choice: {
          question_id: seeded.questionId,
          revision: 1,
          status: "settled",
          decision: "open_target",
          result_session_ref: seeded.targetRef
        }
      })

      const database = new DatabaseSync(filename, { readOnly: true })
      try {
        const events = database
          .prepare(
            `SELECT data_json FROM journal_records
             WHERE stream_id = ? AND event_type = 'focus_choice_changed'
             ORDER BY sequence`
          )
          .all(SESSION_LIFECYCLE_STREAM_ID)
          .map((row) => JSON.parse(String(row.data_json)) as Record<string, unknown>)
        expect(events).toEqual([
          {
            type: "focus_choice_changed",
            space_id: seeded.spaceId,
            question_id: seeded.questionId,
            revision: 0,
            status: "offered"
          },
          {
            type: "focus_choice_changed",
            space_id: seeded.spaceId,
            question_id: seeded.questionId,
            revision: 1,
            status: "settled"
          }
        ])
      } finally {
        database.close()
      }
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })
})
