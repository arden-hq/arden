import {
  AGENT_EVENT_TAG,
  MODEL_PROVIDER_PROTOCOL,
  type ToolCall,
  type ToolStarted
} from "@arden-hq/loop"
import { AUTOMATION_CONTEXT_MODE } from "@arden-hq/protocol/automations"
import { RUN_ACTIVITY_TARGET, RUN_STATUS, type RunActivity } from "@arden-hq/protocol/chat"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { DateTime, Effect, Layer, Semaphore } from "effect"
import { describe, expect, it, vi } from "vitest"
import type { ToolRun } from "../src/chat/durable-tools.js"
import { makeHelperJobs, selectRunPurposePriorMessages } from "../src/chat/helper-jobs.js"
import { makeRunPurposeObserver } from "../src/chat/run-driver.js"
import { ModelProviderService } from "../src/models/provider.js"
import {
  StructuredCompletion,
  type TextCompletionInput
} from "../src/models/structured-completion.js"
import { ChatWriteStore } from "../src/persistence/chat/store.js"
import { ChatEventStore } from "../src/persistence/events/store.js"
import { RunQueries } from "../src/persistence/runs/queries.js"
import { SessionQueries } from "../src/persistence/sessions/queries.js"
import { SessionStore } from "../src/persistence/sessions/store.js"
import type { StoredMessageEnvelope } from "../src/persistence/transcript/model.js"
import { TranscriptQueries } from "../src/persistence/transcript/queries.js"
import { PROMPTS } from "../src/prompts/catalog.js"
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
}) => {
  const textCalls: Array<TextCompletionInput> = []
  const appended: Array<unknown> = []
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
          return Effect.succeed({
            sessionId: request.sessionId,
            events: request.events.map((item, index) => ({
              sequence: index + 2,
              createdAtMs: 1_000,
              runId: item.runId ?? null,
              event: item.event
            }))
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
              settled: () => resume(Effect.void)
            })
          )
        })
      })
    ).pipe(Effect.provide(layer))
  )

  return { textCalls, appended }
}

describe("run purpose helper job", () => {
  it("formats user text, replies, and images as plain text with cacheScope and zero reasoning effort", async () => {
    const { textCalls, appended } = await executeRunPurpose({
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
      modelOutput: '  "Drafting an X reply."  '
    })

    expect(textCalls).toHaveLength(1)
    const [call] = textCalls
    expect(call).toEqual(
      expect.objectContaining({
        role: "helper",
        system: PROMPTS.runPurpose,
        cacheScope: "run-purpose:session-1",
        maxOutputTokens: 100,
        maxCharacters: 160,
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
          description: "Drafting an X reply",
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
    expect(runLevel.textCalls[0]?.user).not.toContain("Previous status:")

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
    expect(withBatch.textCalls[0]?.user).toBe(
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
    expect(withBatch.textCalls[0]?.user.startsWith(runLevel.textCalls[0]?.user ?? "")).toBe(true)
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
  it("delays begin so quick replies skip the helper, and lets first tool work preempt begin", () => {
    vi.useFakeTimers()
    try {
      const launched: Array<{
        readonly batchIds: ReadonlyArray<string>
        readonly aborted: () => boolean
        readonly settle: () => void
      }> = []

      const observer = makeRunPurposeObserver({
        run: runFixture(),
        turnId: "turn-2",
        messages: [],
        beginDelayMs: 1_000,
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
      vi.advanceTimersByTime(500)
      expect(launched).toHaveLength(0)

      observer.stop()
      vi.advanceTimersByTime(2_000)
      expect(launched).toHaveLength(0)

      const observer2 = makeRunPurposeObserver({
        run: runFixture(),
        turnId: "turn-2",
        messages: [],
        beginDelayMs: 1_000,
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
      vi.advanceTimersByTime(1_000)
      expect(launched).toHaveLength(1)
      expect(launched[0]?.batchIds).toEqual([])

      observer2.work(toolStartedEvent("call-1", "file_read"))
      expect(launched[0]?.aborted()).toBe(true)
      expect(launched).toHaveLength(2)
      expect(launched[1]?.batchIds).toEqual(["call-1"])
      observer2.stop()
    } finally {
      vi.useRealTimers()
    }
  })

  it("throttles rapid tool batches to the cooldown window and resets immediately on steer", () => {
    vi.useFakeTimers()
    try {
      const launched: Array<{
        readonly batchIds: ReadonlyArray<string>
        readonly aborted: () => boolean
        readonly settle: () => void
      }> = []

      const observer = makeRunPurposeObserver({
        run: runFixture(),
        turnId: "turn-2",
        messages: [],
        beginDelayMs: 1_000,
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
      vi.advanceTimersByTime(400)
      observer.work(toolStartedEvent("call-1", "file_read"))
      expect(launched).toHaveLength(1)
      expect(launched[0]?.batchIds).toEqual(["call-1"])
      launched[0]?.settle()

      vi.advanceTimersByTime(1_000)
      observer.work(toolStartedEvent("call-2", "file_read"))
      vi.advanceTimersByTime(1_000)
      observer.work(toolStartedEvent("call-3", "file_edit"))
      expect(launched).toHaveLength(1)

      vi.advanceTimersByTime(6_000)
      expect(launched).toHaveLength(2)
      expect(launched[1]?.batchIds).toEqual(["call-3"])

      observer.steer([])
      expect(launched[1]?.aborted()).toBe(true)
      expect(launched).toHaveLength(3)
      expect(launched[2]?.batchIds).toEqual([])
      observer.stop()
    } finally {
      vi.useRealTimers()
    }
  })
})
