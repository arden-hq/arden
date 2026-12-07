import {
  AGENT_EVENT_TAG,
  MODEL_PROVIDER_PROTOCOL,
  StopReason,
  type ModelProvider,
  type ToolCall,
  type ToolStarted
} from "@arden-hq/loop"
import { AUTOMATION_CONTEXT_MODE } from "@arden-hq/protocol/automations"
import { RUN_ACTIVITY_TARGET, RUN_STATUS, type RunActivity } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { sleep } from "@arden-hq/std/sleep"
import { DateTime, Effect, Layer, Schema, Semaphore } from "effect"
import { describe, expect, it, vi } from "vitest"
import type { ToolRun } from "../src/chat/durable-tools.js"
import {
  makeHelperJobs,
  selectRunPurposePriorMessages,
  type RunPurposeResult
} from "../src/chat/helper-jobs.js"
import { ChatMessage } from "../src/chat/message.js"
import { makeRunPurposeObserver } from "../src/chat/run-driver.js"
import type { ChatRunner } from "../src/chat/runner-contract.js"
import { ModelCatalog } from "../src/models/catalog.js"
import { ModelProviderService } from "../src/models/provider.js"
import {
  STRUCTURED_COMPLETION_FAILURE,
  StructuredCompletion,
  StructuredCompletionError,
  type StructuredCompletionInput,
  type TextCompletionInput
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
import { PROMPTS } from "../src/prompts/catalog.js"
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

const executeRunPurpose = async (options: {
  readonly priorMessages?: ReadonlyArray<StoredMessageEnvelope>
  readonly inputs: ReadonlyArray<StoredMessageEnvelope>
  readonly batch?: ReadonlyArray<ToolCall>
  readonly currentActivity?: RunActivity
  readonly modelOutput?: string
  readonly structuredUnavailable?: boolean
}) => {
  const structuredCalls: Array<StructuredCompletionInput<Schema.ConstraintDecoder<unknown>>> = []
  const textCalls: Array<TextCompletionInput> = []
  const appended: Array<unknown> = []
  let settledResult: RunPurposeResult = { outcome: "failed" }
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
          structuredCalls.push(input)
          if (options.structuredUnavailable === true) {
            return Effect.fail(
              new StructuredCompletionError({
                reason: STRUCTURED_COMPLETION_FAILURE.unavailable,
                message: "Structured output unsupported"
              })
            )
          }
          return Schema.decodeUnknownEffect(input.output)({
            description: options.modelOutput ?? "Drafting an X reply"
          }).pipe(
            Effect.mapError(
              () =>
                new StructuredCompletionError({
                  reason: STRUCTURED_COMPLETION_FAILURE.invalid_output,
                  message: "Invalid test fixture output"
                })
            )
          )
        },
        runText: (input) => {
          textCalls.push(input)
          return Effect.succeed(options.modelOutput ?? "Drafting an X reply")
        }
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
        currentActivity: () => options.currentActivity,
        append: (request) => {
          appended.push(...request.events)
          const events = request.events.map((item, index) => ({
            sequence: index + 2,
            createdAtMs: 1_000,
            runId: item.runId ?? null,
            event: item.event
          }))
          return Effect.succeed({
            sessionId: request.sessionId,
            headSequence: events[events.length - 1]?.sequence ?? 1,
            events
          })
        }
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
        turnInputs: () => Effect.succeed(options.inputs)
      })
    )
  )

  await Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const lifecycle = Semaphore.makeUnsafe(1)
        const jobs = yield* makeHelperJobs({ lifecycle })
        yield* Effect.callback<void>((resume) => {
          Effect.runFork(
            jobs.scheduleRunPurpose({
              run: runFixture(),
              turnId: "turn-2",
              priorMessages: options.priorMessages ?? [],
              batch: options.batch ?? [],
              unchanged: () => true,
              settled: (result) => {
                settledResult = result
                resume(Effect.void)
              }
            })
          )
        })
      })
    ).pipe(Effect.provide(layer))
  )

  return { structuredCalls, textCalls, appended, settledResult }
}

describe("run purpose helper job", () => {
  it("uses native structured output with cacheScope and normalizes inline backticks and citation brackets", async () => {
    const { structuredCalls, textCalls, appended, settledResult } = await executeRunPurpose({
      inputs: [
        {
          message_id: "m-2",
          role: ROLE.user,
          created_at: "2026-12-07T14:00:00.000Z",
          replyTo: {
            messageId: "m-1",
            role: ROLE.assistant,
            content: "Here is the draft thread."
          },
          content: [
            { type: "text", text: "Write a sharp X reply to this post" },
            { type: "image", media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUg==" }
          ]
        }
      ],
      modelOutput: '  "Checking `submission.yaml` 【1】."  \nSecond line ignored'
    })

    expect(structuredCalls).toHaveLength(1)
    expect(textCalls).toHaveLength(0)
    expect(settledResult.outcome).toBe("published")
    const [call] = structuredCalls
    expect(call).toEqual(
      expect.objectContaining({
        role: "helper",
        system: PROMPTS.runPurpose,
        outputName: "run_activity",
        cacheScope: "run-purpose:session-1",
        maxOutputTokens: 100,
        maxReasoningEffort: "none"
      })
    )
    expect(call?.user).toBe(
      [
        "Current request:",
        "User:",
        "Replying to:",
        "Here is the draft thread.",
        "Write a sharp X reply to this post",
        "[image]"
      ].join("\n")
    )
    expect(call?.user).not.toContain('\\"')
    expect(call?.user).not.toContain("iVBORw0KGgo")
    expect(appended).toEqual([
      {
        runId: "run-1",
        event: {
          type: "run_activity",
          run_id: "run-1",
          description: "Checking submission.yaml",
          target: { kind: RUN_ACTIVITY_TARGET.run }
        }
      }
    ])
  })

  it("falls back to runText when structured output is unavailable", async () => {
    const { structuredCalls, textCalls, appended } = await executeRunPurpose({
      inputs: [
        {
          message_id: "m-2",
          role: ROLE.user,
          created_at: "2026-12-07T14:00:00.000Z",
          content: "Check my calendar"
        }
      ],
      structuredUnavailable: true,
      modelOutput: "Checking calendar events"
    })

    expect(structuredCalls).toHaveLength(1)
    expect(textCalls).toHaveLength(1)
    expect(appended).toEqual([
      {
        runId: "run-1",
        event: {
          type: "run_activity",
          run_id: "run-1",
          description: "Checking calendar events",
          target: { kind: RUN_ACTIVITY_TARGET.run }
        }
      }
    ])
  })

  it("places static prior and current conversation before dynamic Previous status and tool calls", async () => {
    const existing: RunActivity = {
      run_id: "run-1",
      sequence: 1,
      description: "Old task wording",
      purpose: "Old task wording",
      run_purpose: "Old task wording",
      operations: [],
      active_tool_call_ids: []
    }
    const priorMessages: ReadonlyArray<StoredMessageEnvelope> = [
      {
        message_id: "m-0",
        turn_id: "turn-1",
        role: ROLE.user,
        created_at: "2026-12-07T13:58:00.000Z",
        content: "Find my Stripe invoice for November"
      },
      {
        message_id: "m-1",
        turn_id: "turn-1",
        role: ROLE.assistant,
        created_at: "2026-12-07T13:59:00.000Z",
        content: "Should I check Gmail or the billing portal?"
      }
    ]
    const currentInput: StoredMessageEnvelope = {
      message_id: "m-2",
      turn_id: "turn-2",
      role: ROLE.user,
      created_at: "2026-12-07T14:00:00.000Z",
      content: "Gmail please"
    }

    const runLevel = await executeRunPurpose({
      priorMessages,
      inputs: [currentInput],
      currentActivity: existing,
      modelOutput: "Checking Gmail for the Stripe invoice"
    })
    expect(runLevel.structuredCalls[0]?.user).not.toContain("Previous status:")

    const batch: ReadonlyArray<ToolCall> = [
      {
        id: "call-1",
        type: "function",
        display_title: "Searching Gmail for Stripe invoice",
        function: {
          name: "email_search",
          arguments: '{"query":"from:stripe invoice"}'
        }
      }
    ]
    const withBatch = await executeRunPurpose({
      priorMessages,
      inputs: [currentInput],
      batch,
      currentActivity: existing,
      modelOutput: "Searching Gmail for Stripe invoice"
    })
    expect(withBatch.structuredCalls[0]?.user).toBe(
      [
        "Recent conversation:",
        "User:",
        "Find my Stripe invoice for November",
        "",
        "Assistant:",
        "Should I check Gmail or the billing portal?",
        "",
        "Current request:",
        "User:",
        "Gmail please",
        "",
        "Previous status: Old task wording",
        "",
        "Starting tool calls:",
        '- email_search (display_title: Searching Gmail for Stripe invoice; args: {"query":"from:stripe invoice"})'
      ].join("\n")
    )
    expect(
      withBatch.structuredCalls[0]?.user.startsWith(runLevel.structuredCalls[0]?.user ?? "")
    ).toBe(true)
    expect(withBatch.appended).toEqual([
      {
        runId: "run-1",
        event: {
          type: "run_activity",
          run_id: "run-1",
          description: "Searching Gmail for Stripe invoice",
          target: { kind: RUN_ACTIVITY_TARGET.calls, tool_call_ids: ["call-1"] }
        }
      }
    ])
  })

  it("selects recent prior turns before turnId and excludes fresh automations and empty tool carriers", () => {
    const history: ReadonlyArray<StoredMessageEnvelope> = [
      {
        message_id: "u-0",
        turn_id: "turn-0",
        role: ROLE.user,
        created_at: "2026-12-07T13:50:00.000Z",
        content: "Older user message"
      },
      {
        message_id: "a-0-tools",
        turn_id: "turn-0",
        role: ROLE.assistant,
        created_at: "2026-12-07T13:50:05.000Z",
        content: ""
      },
      {
        message_id: "t-0",
        turn_id: "turn-0",
        role: ROLE.tool,
        created_at: "2026-12-07T13:50:06.000Z",
        content: '{"ok":true}'
      },
      {
        message_id: "a-0",
        turn_id: "turn-0",
        role: ROLE.assistant,
        created_at: "2026-12-07T13:50:10.000Z",
        content: "First answer"
      },
      {
        message_id: "u-1",
        turn_id: "turn-1",
        role: ROLE.user,
        created_at: "2026-12-07T13:55:00.000Z",
        content: "Second question"
      },
      {
        message_id: "a-1-superseded",
        turn_id: "turn-1",
        role: ROLE.assistant,
        created_at: "2026-12-07T13:55:05.000Z",
        superseded: true,
        content: "Superseded draft"
      },
      {
        message_id: "a-1",
        turn_id: "turn-1",
        role: ROLE.assistant,
        created_at: "2026-12-07T13:55:10.000Z",
        content: "Second answer"
      },
      {
        message_id: "turn-2",
        turn_id: "turn-2",
        role: ROLE.user,
        created_at: "2026-12-07T14:00:00.000Z",
        content: "Do the second one"
      }
    ]

    expect(
      selectRunPurposePriorMessages(history, "turn-2", null).map((message) => message.message_id)
    ).toEqual(["u-0", "a-0", "u-1", "a-1"])
    expect(selectRunPurposePriorMessages(history, "turn-2", AUTOMATION_CONTEXT_MODE.fresh)).toEqual(
      []
    )
  })
})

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
      observer.finishTool("call-3")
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
    const recordedRequests: Array<
      ReadonlyArray<{ readonly role: string; readonly content: string }>
    > = []
    const replies = [
      "Checking the Stripe invoice in Gmail",
      "Searching Gmail for Stripe",
      "",
      "Switching to check Ramp receipts",
      "Searching Gmail for Ramp"
    ]
    let replyIndex = 0
    const inputs: Array<StoredMessageEnvelope> = [
      {
        message_id: "m-2",
        turn_id: "turn-2",
        role: ROLE.user,
        created_at: "2026-12-07T14:00:00.000Z",
        content: "Find my Stripe invoice in Gmail"
      }
    ]
    const priorMessages: ReadonlyArray<StoredMessageEnvelope> = [
      {
        message_id: "m-0",
        turn_id: "turn-1",
        role: ROLE.user,
        created_at: "2026-12-07T13:58:00.000Z",
        content: "Help with November expenses"
      }
    ]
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
            const description = replies[replyIndex] ?? "Working"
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
      Layer.succeed(
        SessionQueries,
        partialService<SessionQueries["Service"]>("SessionQueries", {})
      ),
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
          turnInputs: () => Effect.succeed([...inputs])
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
          const nextSettled = () =>
            new Promise<void>((resolve) => {
              waitSettled = resolve
            })
          const observer = makeRunPurposeObserver({
            run: runFixture(),
            turnId: "turn-2",
            messages: [],
            priorMessages,
            beginDelayMs: 0,
            refreshCooldownMs: 0,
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

          let done = nextSettled()
          observer.begin()
          yield* Effect.promise(() => done)

          done = nextSettled()
          nowMs += 10_000
          observer.work(toolStartedEvent("call-1", "email_search"))
          yield* Effect.promise(() => done)

          done = nextSettled()
          nowMs += 10_000
          observer.work(toolStartedEvent("call-2", "email_read"))
          yield* Effect.promise(() => done)

          inputs.push({
            message_id: "m-3",
            turn_id: "turn-2",
            role: ROLE.user,
            created_at: "2026-12-07T14:01:00.000Z",
            content: "Actually check Ramp receipts instead"
          })
          done = nextSettled()
          nowMs += 10_000
          observer.steer([])
          yield* Effect.promise(() => done)

          done = nextSettled()
          nowMs += 10_000
          observer.work(toolStartedEvent("call-3", "email_search"))
          yield* Effect.promise(() => done)

          observer.stop()
        })
      ).pipe(Effect.provide(layer))
    )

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
