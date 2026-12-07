import {
  AGENT_EVENT_TAG,
  MODEL_PROVIDER_PROTOCOL,
  StopReason,
  type ModelProvider,
  type ToolStarted
} from "@arden-hq/loop"
import { RUN_STATUS } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { sleep } from "@arden-hq/std/sleep"
import { DateTime, Effect, Layer, Schema, Semaphore } from "effect"
import { describe, expect, it, vi } from "vitest"
import type { ToolRun } from "../src/chat/durable-tools.js"
import { makeHelperJobs, type RunPurposeResult } from "../src/chat/helper-jobs.js"
import { ChatMessage } from "../src/chat/message.js"
import { makeRunPurposeObserver } from "../src/chat/run-driver.js"
import type { ChatRunner } from "../src/chat/runner-contract.js"
import { ModelCatalog } from "../src/models/catalog.js"
import { ModelProviderService } from "../src/models/provider.js"
import {
  STRUCTURED_COMPLETION_FAILURE,
  StructuredCompletion,
  StructuredCompletionError,
  type StructuredCompletionInput
} from "../src/models/structured-completion.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { makeSettingsRuntime } from "../src/persistence/models/settings.js"
import { ModelStore } from "../src/persistence/models/store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import type { StoredMessageEnvelope } from "../src/persistence/transcript/model.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { PersistenceWriteQueue } from "../src/persistence/write-queue.js"
import { recoveredSqlitePersistenceLayer } from "../src/runtime/persistence-layer.js"
import { TerminalSessions } from "../src/terminals/service.js"
import { partialService } from "./kit.js"

const runFixture = (signal: AbortSignal = new AbortController().signal): ToolRun => ({
  sessionId: "session-1",
  runId: "run-1",
  turnId: "turn-2",
  signal,
  eventSequence: { value: 1 },
  stop: {
    producing: () => undefined,
    waiting: () => undefined
  }
})

const toolStartedEvent = (toolId: string, name: string): ToolStarted => ({
  _tag: AGENT_EVENT_TAG.toolStarted,
  tool_id: toolId,
  name,
  args: { path: "src/app.ts" },
  host: {
    display_name: name,
    kind: "tool",
    action: "read",
    source: "_system",
    changes_state: false
  }
})

const runObserverScenario = async (options: {
  readonly replies: ReadonlyArray<string>
  readonly inputs: Array<StoredMessageEnvelope>
  readonly priorMessages?: ReadonlyArray<StoredMessageEnvelope>
  readonly refreshCooldownMs?: number
  readonly drive: (ctx: {
    readonly observer: ReturnType<typeof makeRunPurposeObserver>
    readonly advance: (ms: number) => void
    readonly awaitNext: (action: () => void) => Promise<void>
  }) => Promise<void>
}) => {
  const recordedRequests: Array<
    ReadonlyArray<{ readonly role: string; readonly content: string }>
  > = []
  let replyIndex = 0
  const startedAt = DateTime.makeUnsafe("2026-12-07T14:00:00.000Z")
  const layer = Layer.mergeAll(
    ModelProviderService.layer({
      provider: {
        protocolVersion: MODEL_PROVIDER_PROTOCOL,
        stream: () => []
      }
    }),
    Layer.succeed(
      StructuredCompletion,
      partialService<StructuredCompletion["Service"]>("StructuredCompletion", {
        run: <S extends Schema.ConstraintDecoder<unknown>>(
          input: StructuredCompletionInput<S>
        ): Effect.Effect<S["Type"], StructuredCompletionError> => {
          recordedRequests.push([
            { role: ROLE.system, content: input.system },
            ...(input.history ?? []),
            { role: ROLE.user, content: input.user }
          ])
          const description = options.replies[replyIndex] ?? "Working"
          replyIndex += 1
          return Schema.decodeUnknownEffect(input.output)({ description }).pipe(
            Effect.mapError(
              () =>
                new StructuredCompletionError({
                  reason: STRUCTURED_COMPLETION_FAILURE.invalid_output,
                  message: "Invalid output"
                })
            )
          )
        },
        runText: () => Effect.succeed("Working")
      })
    ),
    Layer.succeed(SessionQueries, partialService<SessionQueries["Service"]>("SessionQueries", {})),
    Layer.succeed(SessionStore, partialService<SessionStore["Service"]>("SessionStore", {})),
    Layer.succeed(
      ChatWriteStore,
      partialService<ChatWriteStore["Service"]>("ChatWriteStore", {
        peekPendingInput: () => Effect.succeed(false)
      })
    ),
    Layer.succeed(
      ChatEventStore,
      partialService<ChatEventStore["Service"]>("ChatEventStore", {
        currentActivity: () => undefined,
        append: (request) =>
          Effect.succeed({
            sessionId: request.sessionId,
            headSequence: 2,
            events: request.events.map((item, index) => ({
              sequence: index + 2,
              createdAtMs: 1_000,
              runId: item.runId ?? null,
              event: item.event
            }))
          })
      })
    ),
    Layer.succeed(
      RunQueries,
      partialService<RunQueries["Service"]>("RunQueries", {
        get: () =>
          Effect.succeed({
            runId: "run-1",
            sessionId: "session-1",
            turnId: "turn-2",
            status: RUN_STATUS.running,
            stopReason: null,
            startedAt,
            updatedAt: startedAt,
            endedAt: null,
            lastSequence: null,
            metadata: {},
            errorCode: null,
            errorMessage: null,
            clientId: null,
            modelId: null,
            reasoningEffort: null
          })
      })
    ),
    Layer.succeed(
      TranscriptQueries,
      partialService<TranscriptQueries["Service"]>("TranscriptQueries", {
        turnInputs: () => Effect.succeed([...options.inputs])
      })
    )
  )

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const lifecycle = Semaphore.makeUnsafe(1)
        const jobs = yield* makeHelperJobs({ lifecycle })
        let nowMs = 1_000
        let waitSettled: (() => void) | undefined
        const observer = makeRunPurposeObserver({
          run: runFixture(),
          turnId: "turn-2",
          messages: [],
          ...(options.priorMessages === undefined ? {} : { priorMessages: options.priorMessages }),
          beginDelayMs: 0,
          refreshCooldownMs: options.refreshCooldownMs ?? 0,
          callTimeoutMs: 0,
          now: () => nowMs,
          launch: (request, settled) => {
            Effect.runFork(
              jobs.scheduleRunPurpose({
                ...request,
                settled: (result) => {
                  settled(result)
                  const resolve = waitSettled
                  waitSettled = undefined
                  resolve?.()
                }
              })
            )
          }
        })
        yield* Effect.promise(() =>
          options.drive({
            observer,
            advance: (ms) => {
              nowMs += ms
            },
            awaitNext: (action) =>
              new Promise<void>((resolve) => {
                waitSettled = resolve
                action()
              })
          })
        )
        observer.stop()
      })
    ).pipe(Effect.provide(layer))
  )
  return recordedRequests
}

describe("run purpose observer cadence", () => {
  it("delays begin so quick replies skip the helper, and lets in-flight begin finish before queuing first work", () => {
    vi.useFakeTimers()
    try {
      const launched: Array<{
        readonly batchIds: ReadonlyArray<string>
        readonly aborted: () => boolean
        readonly settle: (result: RunPurposeResult) => void
      }> = []

      const observer = makeRunPurposeObserver({
        run: runFixture(),
        turnId: "turn-2",
        messages: [],
        beginDelayMs: 400,
        refreshCooldownMs: 8_000,
        now: () => Date.now(),
        launch: (request, settled) => {
          launched.push({
            batchIds: request.batch.map((call) => call.id),
            aborted: () => request.run.signal.aborted,
            settle: settled
          })
        }
      })

      observer.begin()
      vi.advanceTimersByTime(200)
      expect(launched).toHaveLength(0)

      observer.stop()
      vi.advanceTimersByTime(1_000)
      expect(launched).toHaveLength(0)

      const observer2 = makeRunPurposeObserver({
        run: runFixture(),
        turnId: "turn-2",
        messages: [],
        beginDelayMs: 400,
        refreshCooldownMs: 8_000,
        now: () => Date.now(),
        launch: (request, settled) => {
          launched.push({
            batchIds: request.batch.map((call) => call.id),
            aborted: () => request.run.signal.aborted,
            settle: settled
          })
        }
      })

      observer2.begin()
      vi.advanceTimersByTime(400)
      expect(launched).toHaveLength(1)
      expect(launched[0]?.batchIds).toEqual([])

      observer2.work(toolStartedEvent("call-1", "file_read"))
      observer2.work(toolStartedEvent("call-2", "file_edit"))
      expect(launched[0]?.aborted()).toBe(false)
      expect(launched).toHaveLength(1)

      launched[0]?.settle({ outcome: "published" })
      expect(launched).toHaveLength(2)
      expect(launched[1]?.batchIds).toEqual(["call-2"])
      observer2.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("respects cooldown on failures, drops completed batches, resets on skipped/steer", () => {
    vi.useFakeTimers()
    try {
      const launched: Array<{
        readonly batchIds: ReadonlyArray<string>
        readonly aborted: () => boolean
        readonly settle: (result: RunPurposeResult) => void
      }> = []

      const observer = makeRunPurposeObserver({
        run: runFixture(),
        turnId: "turn-2",
        messages: [],
        beginDelayMs: 400,
        refreshCooldownMs: 8_000,
        now: () => Date.now(),
        launch: (request, settled) => {
          launched.push({
            batchIds: request.batch.map((call) => call.id),
            aborted: () => request.run.signal.aborted,
            settle: settled
          })
        }
      })

      observer.begin()
      vi.advanceTimersByTime(200)
      observer.work(toolStartedEvent("call-1", "file_read"))
      expect(launched).toHaveLength(1)
      expect(launched[0]?.batchIds).toEqual(["call-1"])
      launched[0]?.settle({ outcome: "skipped" })

      vi.advanceTimersByTime(500)
      observer.work(toolStartedEvent("call-2", "file_read"))
      expect(launched).toHaveLength(2)
      expect(launched[1]?.batchIds).toEqual(["call-2"])
      launched[1]?.settle({ outcome: "failed" })

      vi.advanceTimersByTime(1_000)
      observer.work(toolStartedEvent("call-3", "file_read"))
      observer.finishTool({ tool_id: "call-3", name: "file_read", is_error: false })
      vi.advanceTimersByTime(7_000)
      expect(launched).toHaveLength(2)

      observer.work(toolStartedEvent("call-4", "file_edit"))
      expect(launched).toHaveLength(3)
      expect(launched[2]?.batchIds).toEqual(["call-4"])

      observer.steer([])
      expect(launched[2]?.aborted()).toBe(true)
      expect(launched).toHaveLength(4)
      expect(launched[3]?.batchIds).toEqual([])
      observer.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("aborts a stalled helper call on timeout and immediately launches the queued tool batch", () => {
    vi.useFakeTimers()
    try {
      let timeouts = 0
      const launched: Array<{
        readonly batchIds: ReadonlyArray<string>
        readonly aborted: () => boolean
        readonly settle: (result: RunPurposeResult) => void
      }> = []

      const observer = makeRunPurposeObserver({
        run: runFixture(),
        turnId: "turn-2",
        messages: [],
        beginDelayMs: 400,
        refreshCooldownMs: 8_000,
        callTimeoutMs: 10_000,
        now: () => Date.now(),
        onTimeout: () => {
          timeouts += 1
        },
        launch: (request, settled) => {
          launched.push({
            batchIds: request.batch.map((call) => call.id),
            aborted: () => request.run.signal.aborted,
            settle: settled
          })
        }
      })

      observer.begin()
      vi.advanceTimersByTime(400)
      expect(launched).toHaveLength(1)
      expect(launched[0]?.batchIds).toEqual([])

      vi.advanceTimersByTime(3_000)
      observer.work(toolStartedEvent("call-1", "file_list"))
      expect(launched).toHaveLength(1)

      vi.advanceTimersByTime(7_000)
      expect(timeouts).toBe(1)
      expect(launched[0]?.aborted()).toBe(true)
      expect(launched).toHaveLength(2)
      expect(launched[1]?.batchIds).toEqual(["call-1"])
      observer.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("maintains a byte-identical append-only helper prefix across tool batches, failures, and steers", async () => {
    const inputs: Array<StoredMessageEnvelope> = [
      {
        message_id: "m-2",
        turn_id: "turn-2",
        role: ROLE.user,
        created_at: "2026-12-07T14:00:00.000Z",
        content: "Find my Stripe invoice in Gmail"
      }
    ]
    const recordedRequests = await runObserverScenario({
      replies: [
        "Checking the Stripe invoice in Gmail",
        "Searching Gmail for Stripe",
        "",
        "Switching to check Ramp receipts",
        "Searching Gmail for Ramp"
      ],
      inputs,
      priorMessages: [
        {
          message_id: "m-0",
          turn_id: "turn-1",
          role: ROLE.user,
          created_at: "2026-12-07T13:58:00.000Z",
          content: "Help with November expenses"
        }
      ],
      drive: async ({ observer, advance, awaitNext }) => {
        await awaitNext(() => observer.begin())
        advance(10_000)
        await awaitNext(() => observer.work(toolStartedEvent("call-1", "email_search")))
        advance(10_000)
        await awaitNext(() => observer.work(toolStartedEvent("call-2", "email_read")))
        inputs.push({
          message_id: "m-3",
          turn_id: "turn-2",
          role: ROLE.user,
          created_at: "2026-12-07T14:01:00.000Z",
          content: "Actually check Ramp receipts instead"
        })
        advance(10_000)
        await awaitNext(() => observer.steer([]))
        advance(10_000)
        await awaitNext(() => observer.work(toolStartedEvent("call-3", "email_search")))
      }
    })

    expect(recordedRequests).toHaveLength(5)
    const [req0, req1, req2Failed, req3Steer, req4AfterSteer] = recordedRequests
    expect(req0).toHaveLength(2)
    expect(req1?.slice(0, 2)).toEqual(req0)
    expect(req1?.[2]).toEqual({
      role: ROLE.assistant,
      content: '{"description":"Checking the Stripe invoice in Gmail"}'
    })
    expect(req1?.[3]?.content).toContain("Starting tool calls:")
    expect(req1?.[3]?.content).not.toContain("Current request:")

    expect(req2Failed?.slice(0, 4)).toEqual(req1)
    expect(req3Steer?.slice(0, 4)).toEqual(req1)
    expect(req3Steer).toHaveLength(6)
    expect(req3Steer?.[5]?.content).toBe(
      ["Updated request:", "User:", "Actually check Ramp receipts instead"].join("\n")
    )

    expect(req4AfterSteer?.slice(0, 6)).toEqual(req3Steer)
    expect(req4AfterSteer).toHaveLength(8)
    expect(req4AfterSteer?.[7]?.content).toContain("Starting tool calls:")
  })

  it("includes completed tool trail across cooldown skips and assistant notes without breaking prefix caching", async () => {
    const recordedRequests = await runObserverScenario({
      replies: [
        "Checking auth refresh tests",
        "Fixing token refresh error in auth tests",
        "Verifying auth test suite passes"
      ],
      inputs: [
        {
          message_id: "m-2",
          turn_id: "turn-2",
          role: ROLE.user,
          created_at: "2026-12-07T14:00:00.000Z",
          content: "Fix the failing auth refresh tests"
        }
      ],
      refreshCooldownMs: 8_000,
      drive: async ({ observer, advance, awaitNext }) => {
        await awaitNext(() => observer.work(toolStartedEvent("call-1", "shell")))
        observer.finishTool({
          tool_id: "call-1",
          name: "shell",
          is_error: true,
          preview: "2 failed in auth.test.ts: expired token not rotated"
        })
        advance(2_000)
        observer.work(toolStartedEvent("call-2", "file_read"))
        observer.finishTool({
          tool_id: "call-2",
          name: "file_read",
          is_error: false,
          preview: "Read src/auth/refresh.ts (142 lines)"
        })
        observer.checkpoint([
          {
            role: ROLE.assistant,
            content: "",
            reasoning_content:
              "First let me check the failing spec.\n\nThe refresh token clock skew check rejects valid tokens; editing src/auth/refresh.ts now.",
            tool_calls: [
              {
                id: "call-3",
                type: "function",
                display_title: "Updating refresh.ts",
                function: { name: "file_edit", arguments: '{"path":"src/auth/refresh.ts"}' }
              }
            ]
          }
        ])
        advance(8_000)
        await awaitNext(() => observer.work(toolStartedEvent("call-3", "file_edit")))
        observer.finishTool({
          tool_id: "call-3",
          name: "file_edit",
          is_error: false,
          preview: "Updated src/auth/refresh.ts"
        })
        observer.checkpoint([
          {
            role: ROLE.assistant,
            content: "Updated the clock skew check; re-running auth tests now.",
            tool_calls: [
              {
                id: "call-4",
                type: "function",
                display_title: "Running auth tests",
                function: { name: "shell", arguments: '{"cmd":"vitest auth.test.ts"}' }
              }
            ]
          }
        ])
        advance(9_000)
        await awaitNext(() => observer.work(toolStartedEvent("call-4", "shell")))
      }
    })

    expect(recordedRequests).toHaveLength(3)
    const [req0, req1, req2] = recordedRequests
    expect(req1?.slice(0, 2)).toEqual(req0)
    expect(req1?.[3]?.content).toContain("Completed since last update:")
    expect(req1?.[3]?.content).toContain(
      "- shell (error: 2 failed in auth.test.ts: expired token not rotated)"
    )
    expect(req1?.[3]?.content).toContain("- file_read (ok: Read src/auth/refresh.ts (142 lines))")
    expect(req1?.[3]?.content).toContain(
      "Agent note:\nThe refresh token clock skew check rejects valid tokens; editing src/auth/refresh.ts now."
    )
    expect(req1?.[3]?.content).toContain("Starting tool calls:")

    expect(req2?.slice(0, 4)).toEqual(req1)
    expect(req2?.[5]?.content).toContain("- file_edit (ok: Updated src/auth/refresh.ts)")
    expect(req2?.[5]?.content).not.toContain("expired token not rotated")
    expect(req2?.[5]?.content).toContain(
      "Agent note:\nUpdated the clock skew check; re-running auth tests now."
    )
  })

  it("publishes run_activity for a spawned research agent end-to-end through StructuredCompletion", async () => {
    let parentSessionId = ""
    let childSessionId = ""
    let childRunId = ""
    let observedChildPurpose: string | null = null
    let checkChildActivity: ((sessionId: string, runId: string) => void) | undefined

    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({
        hostedTools: [],
        structuredOutput: "native",
        outputLimit: "omitted"
      }),
      stream: (request) => [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: '{"description":"Inspecting projects in ~/src"}',
            output_parts: [
              { type: "text", text: "Thinking out loud", phase: "commentary" },
              {
                type: "text",
                text: '{"description":"Inspecting projects in ~/src"}',
                phase: "final_answer"
              }
            ],
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 120, completion_tokens: 18 },
          model: request.model
        }
      ]
    }

    const runner: ChatRunner = async function* (input) {
      await input.admitModelRequest("sample-1")
      if (input.sessionId !== parentSessionId) {
        childSessionId = input.sessionId
        childRunId = input.runId
        await sleep(600)
        yield {
          _tag: AGENT_EVENT_TAG.toolStarted,
          tool_id: "call-child-1",
          name: "file_list",
          args: { path: "~/src" },
          host: {
            display_name: "List Files",
            kind: "filesystem",
            action: "read",
            source: "_filesystem",
            changes_state: false
          }
        }
        await sleep(250)
        checkChildActivity?.(childSessionId, childRunId)
        yield {
          text: "Inspected ~/src",
          messages: input.messages,
          stop_reason: StopReason.END_TURN,
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            cache_read_tokens: 0,
            cache_write_tokens: 0
          },
          duration_ms: 850,
          tool_time_ms: 10,
          steps: 1,
          last_input_tokens: 15
        }
        return
      }
      await input.tools.execute(
        {
          toolCallId: "call-spawn-1",
          name: "spawn_agent",
          args: {
            name: "Review src projects",
            task: "Inspect user's ~/src projects",
            mode: "research"
          },
          changesState: true
        },
        () =>
          input.tools.spawnAgent({
            toolCallId: "call-spawn-1",
            arguments: {
              name: "Review src projects",
              task: "Inspect user's ~/src projects",
              mode: "research"
            },
            name: "Review src projects",
            task: "Inspect user's ~/src projects",
            mode: "research"
          })
      )
      await sleep(1_100)
      yield {
        text: "Spawned research agent",
        messages: input.messages,
        stop_reason: StopReason.END_TURN,
        usage: {
          prompt_tokens: 10,
          completion_tokens: 5,
          cache_read_tokens: 0,
          cache_write_tokens: 0
        },
        duration_ms: 1_100,
        tool_time_ms: 10,
        steps: 1,
        last_input_tokens: 15
      }
    }

    const storage = recoveredSqlitePersistenceLayer({ dataDir: null, filename: ":memory:" }).pipe(
      Layer.provide(PersistenceWriteQueue.layer)
    )
    const modelLayer = Layer.mergeAll(
      ModelProviderService.layer({ provider }),
      Layer.succeed(
        ModelCatalog,
        partialService<ModelCatalog["Service"]>("ModelCatalog", {
          installed: () =>
            makeSettingsRuntime({
              models: [
                {
                  id: "gpt-6-luna",
                  name: "gpt-6-luna",
                  provider: { id: "openai-codex", name: "OpenAI Codex" },
                  reasoningEfforts: ["low", "medium"],
                  context: { hardLimit: 32_768, compactionTrigger: 26_214 }
                }
              ],
              defaults: {
                chatModelId: "gpt-6-luna",
                reasoningEfforts: {},
                roles: {
                  background: { modelId: null, reasoningEffort: null },
                  helper: { modelId: "gpt-6-luna", reasoningEffort: null }
                }
              }
            })
        })
      ),
      Layer.succeed(
        ModelStore,
        partialService<ModelStore["Service"]>("ModelStore", {
          roleSelection: () => Effect.succeed({ modelId: "gpt-6-luna", reasoningEffort: null })
        })
      )
    )
    const completionLayer = StructuredCompletion.layer.pipe(
      Layer.provide(modelLayer),
      Layer.provide(storage)
    )
    const appLayer = ChatMessage.layer({ runner }).pipe(
      Layer.provide(modelLayer),
      Layer.provide(completionLayer),
      Layer.provide(TerminalSessions.layer),
      Layer.provideMerge(storage)
    )

    await Effect.gen(function* () {
      const sender = yield* ChatMessage
      const sessions = yield* SessionStore
      const events = yield* ChatEventStore
      checkChildActivity = (sessionId, runId) => {
        observedChildPurpose = events.currentActivity(sessionId, runId)?.purpose ?? null
      }
      const session = yield* sessions.create({ name: "Parent" })
      parentSessionId = session.sessionId
      yield* sender.send({
        sessionId: session.sessionId,
        clientId: "msg-1",
        message: "check ~/src"
      })
      yield* Effect.promise(() => sleep(1_400))
    }).pipe(Effect.provide(appLayer), Effect.scoped, Effect.runPromise)

    expect(childSessionId.length).toBeGreaterThan(0)
    expect(childRunId.length).toBeGreaterThan(0)
    expect(observedChildPurpose).toBe("Inspecting projects in ~/src")
  })
})
