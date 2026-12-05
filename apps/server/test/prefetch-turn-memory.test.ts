import type { RunMemoryContext, RunMemoryReader } from "@arden-hq/protocol/runs"
import { Effect, Layer } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { expect, it } from "vitest"
import {
  composeTurnContext,
  prefetchTurnMemory,
  type TurnContextServices
} from "../src/context/turn-context.js"
import { WikiEmbeddingIndex } from "../src/embedding/wiki-index.js"
import { ACTOR } from "../src/execution/authority.js"
import { MemoryError } from "../src/memory/capture-batches.js"
import type { MemorySources } from "../src/memory/retrieval.js"
import { Memory, renderSpacePageList, type MemoryTurn } from "../src/memory/service.js"
import { AnswerBlockStore } from "../src/persistence/answer-blocks/store.js"
import {
  DAILY_SUMMARY_AUTOMATION_ID,
  EVENTS_AUTOMATION_ID,
  SYSTEM_HANDLER
} from "../src/persistence/automations/model.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { FocusChoiceStore } from "../src/persistence/focus-choices/store.js"
import { JOB_PURPOSE } from "../src/persistence/job-classification.js"
import { PermissionRules } from "../src/persistence/permissions/rules.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SpaceStore, type PersistedSpace } from "../src/persistence/spaces/store.js"
import { TodoStore } from "../src/persistence/todos/store.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { SkillCatalog } from "../src/skills/service.js"
import type { ToolApprovalPolicy } from "../src/tools/approval-policy.js"
import { Wiki } from "../src/wiki/service.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { ownerEdit, withWikiRepository } from "./fixtures/wiki-repository.js"
import { partialService, runAuthority } from "./kit.js"

const SOURCES: MemorySources = {
  standing: () => ({
    text: "## Core Memory",
    sources: [{ kind: "core", page_id: "me", version: "v1", bytes: 20, outcome: "whole" }]
  }),
  recall: () => ({
    text: "## Memory context",
    sources: [
      {
        kind: "recalled",
        role: "knowledge",
        page_id: "garden",
        version: "v1",
        bytes: 30,
        outcome: "whole"
      }
    ]
  })
}

const GARDEN: PersistedSpace = {
  inference: { enabled: true },
  space_id: "space-1",
  name: "Garden",
  instructions: null,
  instructions_source: null,
  page_id: "garden-space",
  page_path: "spaces/garden.md",
  mark: null,
  created_at: "2026-09-01T00:00:00Z",
  updated_at: "2026-09-01T00:00:00Z",
  archived_at: null
}

const run = async (sources: MemoryTurn["sources"] | undefined, reader: RunMemoryReader) => {
  const records: Array<RunMemoryContext> = []
  const memory: MemoryTurn | undefined = sources && {
    revision: "rev-1",
    readContent: (pageId) =>
      Effect.succeed({ pageId, path: "spaces/garden.md", version: "v1", content: "" }),
    spaceList: (space) => (maxBytes) => renderSpacePageList([], space, maxBytes),
    sources
  }
  const prefetched = await Effect.runPromise(
    prefetchTurnMemory(
      {
        spaces: partialService<SpaceStore["Service"]>("SpaceStore", {
          get: () => Effect.succeed(GARDEN),
          detail: () => Effect.succeed(null)
        }),
        work: partialService("WorkStore", {
          questions: () => Effect.succeed({ questions: [], next: { kind: "end" as const } })
        }),
        chat: {
          recordMemoryContext: (input) => Effect.sync(() => void records.push(input.context))
        }
      },
      {
        sessionId: "chat-1",
        runId: "run-1",
        reader,
        spaceId: undefined,
        query: "garden?",
        memory
      }
    )
  )
  return { prefetched, records }
}

it("an owner is sent and recorded core and recall; a worker gets no recall", async () => {
  const owner = await run(() => Effect.succeed(SOURCES), "owner")
  expect(owner.records).toHaveLength(1)
  expect(owner.records[0]?.sources.map((source) => source.kind)).toEqual(["core", "recalled"])
  let workerRequestedRecall: boolean | undefined
  const worker = await run((input) => {
    workerRequestedRecall = input.recall !== undefined
    return Effect.succeed(SOURCES)
  }, "worker")
  expect(workerRequestedRecall).toBe(false)
  expect(worker.prefetched.memoryContext.core).toHaveLength(1)
  expect(worker.prefetched.memoryContext.recall).toEqual([])
  expect(worker.records).toHaveLength(1)
  expect(worker.records[0]).toMatchObject({ reader: "worker", recall: { kind: "none" } })
})

it("sends and records no sources when the turn has no Memory or Memory fails", async () => {
  const failing = () =>
    Effect.fail(new MemoryError({ operation: "recall", message: "broken", sessionId: "chat-1" }))
  for (const sources of [undefined, failing]) {
    const { prefetched, records } = await run(sources, "owner")
    expect(prefetched.memoryContext.core).toEqual([])
    expect(records).toHaveLength(1)
    expect(records[0]?.sources).toEqual([])
  }
})

it("Events runs receive Core Memory without recall, non-Events automations do not, and Space asks omit Space review copy", async () => {
  const AT = "2026-12-03T10:00:00.000Z"
  await withWikiRepository(async ({ wiki, save }) => {
    await save({
      pageId: "me",
      path: "me.md",
      body: "Priority contacts: Alice from Acme Corp is my lawyer.\n",
      origin: ownerEdit
    })
    await save({
      pageId: "projects-acme",
      path: "projects/acme.md",
      body: "Acme Corp merger details that must not be recalled automatically.\n",
      origin: ownerEdit
    })
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const memory = yield* Effect.scoped(
          Effect.gen(function* () {
            const service = yield* Memory
            return service
          }).pipe(
            Effect.provide(
              Memory.layer().pipe(
                Layer.provide(Layer.succeed(Wiki, wiki)),
                Layer.provide(
                  Layer.succeed(
                    WikiEmbeddingIndex,
                    partialService<WikiEmbeddingIndex["Service"]>("WikiEmbeddingIndex", {
                      search: () => Effect.succeed([])
                    })
                  )
                )
              )
            )
          )
        )

        yield* sql`INSERT INTO spaces (space_id, space_ref, name, name_key, instructions, instructions_source, inference_policy, created_at, updated_at)
          VALUES ('space-legal', 'legal~000001', 'Legal', 'legal', 'Legal instructions', 'manual', '{"enabled":true}', ${AT}, ${AT})`
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, origin_automation_id)
          VALUES ('session-events', 'chat~events', ${AT}, ${AT}, 'chat', ${EVENTS_AUTOMATION_ID})`
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, origin_automation_id)
          VALUES ('session-daily', 'chat~daily', ${AT}, ${AT}, 'chat', ${DAILY_SUMMARY_AUTOMATION_ID})`
        yield* sql`INSERT INTO sessions (session_id, public_ref, started_at, last_activity, session_type, space_id)
          VALUES ('session-legal', 'chat~legal', ${AT}, ${AT}, 'chat', 'space-legal')`

        const eventsAuthority = runAuthority({
          actor: {
            kind: ACTOR.automation,
            automation_id: EVENTS_AUTOMATION_ID,
            purpose: JOB_PURPOSE.system,
            handler: SYSTEM_HANDLER.events
          },
          owns: {
            session_id: "session-events",
            space_id: null,
            automation_id: EVENTS_AUTOMATION_ID,
            chain_depth: 0,
            task_item_id: null
          }
        })
        const dailyAuthority = runAuthority({
          actor: {
            kind: ACTOR.automation,
            automation_id: DAILY_SUMMARY_AUTOMATION_ID,
            purpose: JOB_PURPOSE.system,
            handler: SYSTEM_HANDLER.dailySummary
          },
          owns: {
            session_id: "session-daily",
            space_id: null,
            automation_id: DAILY_SUMMARY_AUTOMATION_ID,
            chain_depth: 0,
            task_item_id: null
          }
        })
        const legalAuthority = runAuthority({
          actor: { kind: ACTOR.taskWorker, item_id: "task-1", space_id: "space-legal" },
          owns: {
            session_id: "session-legal",
            space_id: "space-legal",
            automation_id: null,
            chain_depth: 0,
            task_item_id: "task-1"
          }
        })
        for (const [runId, sessionId, authority] of [
          ["run-events", "session-events", eventsAuthority],
          ["run-daily", "session-daily", dailyAuthority],
          ["run-legal", "session-legal", legalAuthority]
        ] as const) {
          yield* sql`INSERT INTO chat_runs (run_id, session_id, status, started_at, updated_at,
              metadata_json, authority_json, assistant_message_id)
            VALUES (${runId}, ${sessionId}, 'running', ${AT}, ${AT}, '{}',
              ${JSON.stringify(authority)}, ${`${runId}-assistant`})`
        }

        const sessions = yield* SessionQueries
        const services: TurnContextServices = {
          sessions,
          runs: yield* RunQueries,
          skills: partialService<SkillCatalog["Service"]>("SkillCatalog", {
            promptCatalog: () => Effect.succeed(undefined)
          }),
          memory,
          todos: yield* TodoStore,
          spaces: yield* SpaceStore,
          work: partialService<WorkStore["Service"]>("WorkStore", {
            continuationContext: () => Effect.succeed(undefined),
            chatTask: () => Effect.succeed(undefined),
            questions: () =>
              Effect.succeed({
                questions: [
                  {
                    question_id: "q-1",
                    session_id: "session-legal",
                    run_id: "run-legal",
                    status: "open",
                    created_at: new Date().toISOString(),
                    content: { prompt: "Should we file the response?", choices: [] },
                    resolution: null,
                    permission_offer: null,
                    focus_choice: null
                  }
                ],
                next: { kind: "end" as const }
              })
          }),
          wiki,
          focusChoices: yield* FocusChoiceStore,
          answerBlocks: yield* AnswerBlockStore,
          chat: yield* ChatWriteStore,
          permissions: partialService<ToolApprovalPolicy>("ToolApprovalPolicy", {
            live: () => Effect.succeed(undefined)
          }),
          rules: yield* PermissionRules,
          dataDir: "/nonexistent"
        }

        const eventsHeader = yield* sessions.loadHistoryHeader("session-events")
        const dailyHeader = yield* sessions.loadHistoryHeader("session-daily")
        const legalHeader = yield* sessions.loadHistoryHeader("session-legal")
        if (eventsHeader === null || dailyHeader === null || legalHeader === null)
          throw new Error("Missing session header")

        const eventsContext = yield* composeTurnContext(
          services,
          {
            source: "scheduled_task",
            automationId: EVENTS_AUTOMATION_ID,
            policy: {
              taskId: EVENTS_AUTOMATION_ID,
              name: "Events",
              purpose: JOB_PURPOSE.system,
              contextMode: "fresh",
              threadId: null,
              spaceId: null
            },
            header: eventsHeader,
            fork: false,
            ownRun: true
          },
          {
            sessionId: "session-events",
            runId: "run-events",
            messages: [
              {
                message_id: "event-1",
                role: "user",
                content: "Email from Alice about Acme Corp merger details"
              }
            ],
            signal: new AbortController().signal
          }
        )
        const coreSection = eventsContext.sections.find((section) => section.key === "Core Memory")
        expect(coreSection?.text).toContain("Priority contacts: Alice from Acme Corp is my lawyer.")
        expect(
          eventsContext.sections.find((section) => section.key === "Memory recall")
        ).toBeUndefined()
        const [recorded] = yield* sql<{ readonly reader: string; readonly recall_kind: string }>`
          SELECT json_extract(context_manifest_json, '$[0].reader') AS reader,
            json_extract(context_manifest_json, '$[0].recall.kind') AS recall_kind
          FROM run_sidecars WHERE run_id = 'run-events'`
        expect(recorded).toEqual({ reader: "worker", recall_kind: "none" })

        const dailyContext = yield* composeTurnContext(
          services,
          {
            source: "scheduled_task",
            automationId: DAILY_SUMMARY_AUTOMATION_ID,
            policy: {
              taskId: DAILY_SUMMARY_AUTOMATION_ID,
              name: "Daily summary",
              purpose: JOB_PURPOSE.system,
              contextMode: "fresh",
              threadId: null,
              spaceId: null
            },
            header: dailyHeader,
            fork: false,
            ownRun: true
          },
          {
            sessionId: "session-daily",
            runId: "run-daily",
            messages: [],
            signal: new AbortController().signal
          }
        )
        expect(
          dailyContext.sections.find((section) => section.key === "Core Memory")
        ).toBeUndefined()

        const legalContext = yield* composeTurnContext(
          services,
          { source: "personal", header: legalHeader, starting: undefined, special: undefined },
          {
            sessionId: "session-legal",
            runId: "run-legal",
            messages: [],
            signal: new AbortController().signal
          }
        )
        const askedSection = legalContext.sections.find(
          (section) => section.key === "Asked on this Space"
        )
        expect(askedSection?.text).toContain("from any chat or Task, newest first.")
        expect(askedSection?.text).not.toContain("Space review")
      })
    )
  })
})
