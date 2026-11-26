import { AGENT_MODE } from "@arden-hq/protocol/chat"
import { createTool, createToolset, type ToolResult } from "@arden-hq/loop"
import { Effect, Schema } from "effect"
import { SqlClient } from "effect/unstable/sql"
import { describe, expect, it } from "vitest"
import type { ServerToolRun } from "../src/chat/runner-contract.js"
import {
  GRANITE_GGUF_ID,
  LOCAL_EMBEDDING_MODELS,
  LOCAL_MODEL_CATALOG
} from "../src/local-models/catalog.js"
import { renderModelsPreset } from "../src/local-models/models-preset.js"
import type { ModelCatalog } from "../src/models/catalog.js"
import {
  StructuredCompletionError,
  type StructuredCompletion
} from "../src/models/structured-completion.js"
import { ModelEndpointStore } from "../src/persistence/model-endpoints/store.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionLifecycleEvents } from "../src/persistence/sessions/events.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import { SpaceStore } from "../src/persistence/spaces/store.js"
import { SummaryStore } from "../src/persistence/summaries/store.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { WorkStore } from "../src/persistence/work/store.js"
import { makeCaptureRouter } from "../src/routing/capture.js"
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
  it("decodes legacy SQLite model_endpoint_settings with decision and decisionSource keys and strips them on update", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const store = yield* ModelEndpointStore
        const legacy = JSON.stringify({
          search: null,
          decision: {
            baseUrl: "https://api.typesafe.ai",
            format: "systemone",
            model: "jev-1.14.0",
            input: "text+image",
            auth: { kind: "bearer" },
            dimensions: null,
            health: { state: "works" }
          },
          chat: [],
          decisionSource: "endpoint"
        })
        yield* sql`UPDATE monitor_state SET state = ${legacy} WHERE namespace = 'model_endpoint_settings'`

        const read = yield* store.settings()
        expect(read).toEqual({ search: null, chat: [] })

        const updated = yield* store.updateSettings({ search: null })
        expect(updated).toEqual({ search: null, chat: [] })

        const rows = yield* sql<{
          readonly state: string
        }>`SELECT state FROM monitor_state WHERE namespace = 'model_endpoint_settings'`
        expect(JSON.parse(rows[0]?.state ?? "{}")).toEqual({ search: null, chat: [] })
      })
    )
  })

  it("keeps Granite 97M local embedding catalog and LlamaServer preset intact", () => {
    expect(LOCAL_MODEL_CATALOG.map((model) => model.id)).toEqual([GRANITE_GGUF_ID])
    expect(LOCAL_EMBEDDING_MODELS.map((model) => model.id)).toEqual([GRANITE_GGUF_ID])
    const manifest = LOCAL_EMBEDDING_MODELS[0]
    expect(manifest).toBeDefined()
    if (manifest === undefined) return
    const preset = renderModelsPreset([{ manifest, directory: "/tmp/models/granite" }])
    expect(preset).toContain(`[${GRANITE_GGUF_ID}]`)
    expect(preset).toContain("embeddings = true")
    expect(preset).toContain("pooling = cls")
  })

  it("routes screenshots via StructuredCompletion helper role", async () => {
    await withTempDatabase(
      Effect.gen(function* () {
        const spaces = yield* SpaceStore
        const sessions = yield* SessionStore
        const createdSpace = yield* spaces.create({
          name: "Design",
          instructions: { kind: "written", text: "UI mockups and screenshots." }
        })
        const calls: Array<{ readonly role: unknown; readonly usage: unknown }> = []
        const completion: Pick<StructuredCompletion["Service"], "run"> = {
          run: (input) => {
            calls.push({ role: input.role, usage: input.usage })
            return Schema.decodeUnknownEffect(input.output)({
              destination: `space:${createdSpace.space_id}`
            }).pipe(
              Effect.mapError(
                (cause) =>
                  new StructuredCompletionError({
                    reason: "invalid_output",
                    message: String(cause)
                  })
              )
            )
          }
        }
        const route = makeCaptureRouter({
          spaces,
          work: yield* WorkStore,
          sessions,
          summaries: yield* SummaryStore,
          completion
        })
        const decision = yield* route({
          image: { mediaType: "image/png", data: "AAAA" },
          note: "New header mockup"
        })
        expect(calls).toEqual([
          { role: "helper", usage: { kind: "capture", owner: { type: "none" } } }
        ])
        expect(decision).toMatchObject({
          kind: "space",
          spaceId: createdSpace.space_id,
          spaceName: "Design"
        })

        const failingRoute = makeCaptureRouter({
          spaces,
          work: yield* WorkStore,
          sessions,
          summaries: yield* SummaryStore,
          completion: {
            run: () =>
              Effect.fail(
                new StructuredCompletionError({ reason: "unavailable", message: "no helper" })
              )
          }
        })
        const fallback = yield* failingRoute({
          image: { mediaType: "image/png", data: "AAAA" },
          note: "Fallback"
        })
        expect(fallback).toMatchObject({ kind: "space", spaceId: createdSpace.space_id })
      })
    )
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
              occurrence: 0,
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
