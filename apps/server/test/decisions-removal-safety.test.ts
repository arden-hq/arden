import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { createTool, createToolset, type ToolResult } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { describe, expect, it } from "vitest"
import type { ServerToolRun } from "../src/chat/runner-contract.js"
import { LOCAL_MODEL_CATALOG } from "../src/local-models/catalog.js"
import type { ModelCatalog } from "../src/models/catalog.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionLifecycleEvents } from "../src/persistence/sessions/events.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import type { ServerTool } from "../src/tools/define.js"
import { makeWorkflowNodeRunner } from "../src/tools/workflow-node-runner.js"
import { SPAWN_AGENT_TOOL } from "../src/persistence/tools/tool-roles.js"
import type {
  ScriptAgentChildAttemptEvent,
  ScriptAgentObserver
} from "../src/workflows/runtime/contract.js"
import { withTempDatabase } from "./fixtures/temp-database.js"
import { CHAT_WRITE_START, ChatWriteStore } from "../src/persistence/chat/store.js"

describe("I-13c safety facts", () => {
  it("removes bundled Granite local embedding model from the catalog", () => {
    expect(LOCAL_MODEL_CATALOG).toEqual([])
  })

  it("returns parsed JSON from workflow-node-runner and fails without 3x Ajv retries on invalid JSON", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sessions = yield* SessionStore
        const chatWrite = yield* ChatWriteStore
        const runs = yield* RunQueries
        const transcript = yield* TranscriptQueries
        const sessionEvents = yield* SessionLifecycleEvents
        const models = yield* ModelStore
        const modelId = "test-workflow-model"
        const catalog = {
          catalog: () =>
            Effect.succeed({
              providers: [
                {
                  id: "test",
                  models: [{ id: modelId, reasoningEfforts: [] }]
                }
              ]
            })
        } as unknown as ModelCatalog["Service"]

        const runChildWithReply = (replyText: string) =>
          Effect.gen(function* () {
            let spawnCount = 0
            const attempts: Array<ScriptAgentChildAttemptEvent> = []
            const spawnTool = createTool({
              name: SPAWN_AGENT_TOOL,
              description: "Test spawn agent",
              parameters: Schema.toStandardSchemaV1(Schema.Record(Schema.String, Schema.Unknown)),
              metadata: { changes_state: true, detached: true },
              execute: async () => {
                spawnCount += 1
                const clientId = `child-${crypto.randomUUID()}`
                const assistantMessageId = `${clientId}-assistant`
                const child = await Effect.runPromise(
                  sessions.create({ name: `Child ${spawnCount}` }).pipe(
                    Effect.flatMap(({ sessionId }) =>
                      chatWrite
                        .start({
                          sessionId,
                          clientId,
                          requestHash: clientId,
                          assistantMessageId,
                          message: {
                            message_id: clientId,
                            client_id: clientId,
                            created_at: new Date().toISOString(),
                            role: "user",
                            content: "go"
                          }
                        })
                        .pipe(
                          Effect.flatMap((started) => {
                            if (started._tag !== CHAT_WRITE_START.started)
                              return Effect.die("failed to start child run")
                            return chatWrite
                              .finish({
                                runId: started.runId,
                                messages: [
                                  ...started.activeMessages,
                                  {
                                    message_id: assistantMessageId,
                                    role: "assistant",
                                    content: replyText,
                                    created_at: new Date().toISOString()
                                  }
                                ]
                              })
                              .pipe(Effect.as({ sessionId, runId: started.runId }))
                          })
                        )
                    )
                  )
                )
                return {
                  result: "spawned",
                  data: {
                    child_agent: {
                      session_id: child.sessionId,
                      session_ref: `ref-${child.sessionId}`,
                      run_id: child.runId,
                      status: "running",
                      mode: AGENT_MODE.research
                    }
                  }
                }
              }
            }) as unknown as ServerTool

            const toolset = createToolset([spawnTool], {
              toJsonSchema: () => ({ type: "object" })
            })(undefined as never)

            const run = {
              runId: "parent-run",
              executeDetachedTool: async (
                _spec: unknown,
                execute: (context: undefined) => Promise<ToolResult>
              ) => execute(undefined),
              cancelAgent: async () => undefined
            } as unknown as ServerToolRun

            let launches = 0
            const observer: ScriptAgentObserver = {
              recordReuse: () => undefined,
              reserveLaunch: () => {
                launches += 1
                return launches
              },
              recordChildAttempt: async (event) => {
                attempts.push(event)
              }
            }

            const runner = makeWorkflowNodeRunner({
              tools: [spawnTool],
              toolset: () => toolset,
              scope: new Set([SPAWN_AGENT_TOOL]),
              executionProfile: {
                hash: "test",
                modes: {
                  research: { changesState: false },
                  code: { changesState: true },
                  work: { changesState: true }
                }
              },
              run,
              runs,
              transcript,
              sessionEvents,
              models,
              catalog
            })

            const request = {
              parentToolCallId: "parent-call",
              index: 0,
              logicalKey: "step-1",
              specificationHash: "spec-1",
              prompt: "Return JSON",
              mode: "research" as const,
              model: modelId,
              schema: {
                type: "object",
                properties: { ok: { type: "boolean" } },
                required: ["ok"],
                additionalProperties: false
              },
              launch: 1,
              signal: new AbortController().signal
            }
            return { runner, request, observer, getSpawnCount: () => spawnCount, attempts }
          })

        const good = yield* runChildWithReply('{"ok":true}')
        const parsed = yield* Effect.promise(() => good.runner.agent(good.request, good.observer))
        expect(parsed).toEqual({ ok: true })
        expect(good.getSpawnCount()).toBe(1)
        expect(good.attempts.at(-1)?.status).toBe("succeeded")

        const bad = yield* runChildWithReply("not json at all")
        const failure = yield* Effect.promise(() =>
          bad.runner.agent(bad.request, bad.observer).then(
            () => undefined,
            (error: unknown) => error
          )
        )
        expect(failure).toBeInstanceOf(Error)
        expect(bad.getSpawnCount()).toBe(1)
        expect(bad.attempts.at(-1)?.status).toBe("invalid_output")
      })
    )
  })
})
