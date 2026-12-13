import {
  AGENT_EVENT_TAG,
  CACHE_TTL,
  MODEL_PROVIDER_PROTOCOL,
  MODEL_STREAM_ITEM_TAG,
  ToolChoice,
  type ModelProvider,
  type ModelProviderRequest,
  type Toolset
} from "@arden-hq/loop"
import { CHAT_SENT_FROM } from "@arden-hq/protocol/chat"
import { APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer } from "effect"
import { describe, expect, it, vi } from "vitest"
import { makeLoopEventMapper } from "../src/chat/loop-events.js"
import { makeLoopChatRunner } from "../src/chat/loop-runner.js"
import { isInteractiveTurnTrigger } from "../src/chat/run-driver-support.js"
import type { ChatRunnerInput } from "../src/chat/runner-contract.js"
import { withStructuredReplies } from "../src/chat/structured-reply.js"
import { makeTextBubbleBuffer } from "../src/chat/text-bubbles.js"
import { IdleCompactionQueue } from "../src/context/service.js"
import { ModelCatalog } from "../src/models/catalog.js"
import { MODEL_HOST_SOURCE, type ModelHost } from "../src/models/host.js"
import { makeSettingsRuntime } from "../src/persistence/models/settings.js"
import { ModelProviderService } from "../src/models/provider.js"
import { ModelProviderSwitch } from "../src/models/provider-switch.js"

const emptyToolset: Toolset = {
  entries: () => [],
  loadedNames: () => new Set(),
  load: () => undefined,
  execute: () => ({ content: "", preview: "" })
}

const makeRunnerInput = (sessionId: string, interactiveChat: boolean): ChatRunnerInput => ({
  sessionId,
  treeRootSessionId: sessionId,
  runId: `run-${sessionId}`,
  turnId: `turn-${sessionId}`,
  assistantMessageId: `msg-${sessionId}`,
  mintedMessageIds: [],
  model: "claude-sonnet-5-5",
  reasoningEffort: null,
  approvalMode: APPROVAL_MODE.ask,
  outputSchema: null,
  automationId: null,
  interactiveChat,
  messages: [{ role: ROLE.user, content: "Hello" }],
  executionBudget: async () => ({
    spendLimitUsd: null,
    spentUsd: 0,
    tokenLimit: null,
    tokensUsed: 0
  }),
  admitModelRequest: async () => undefined,
  recordModelUsage: async () => undefined,
  waitForPendingMessages: async () => undefined,
  peekPendingInput: async () => false,
  getPendingMessages: async () => [],
  checkpointMessages: async () => undefined,
  keepStopped: () => undefined,
  tools: {
    execute: async (_request, operation) => operation(),
    executeDetached: async () => ({ content: "", is_error: false }),
    spawnAgent: async () => ({ sessionId: "child", runId: "child-run", status: "running" }),
    cancelAgent: async () => ({ status: "cancelled" }),
    sendMessage: async () => ({ status: "accepted", runId: null }),
    detachedRun: async () => ({
      id: "detached",
      sessionId,
      toolCallId: "tc",
      toolName: "tool",
      status: "running"
    }),
    emitToolProgress: async () => undefined,
    emitToolOutput: async () => undefined,
    declareEffectTarget: async () => undefined,
    holdBackground: () => undefined,
    claimBackground: () => [],
    recover: async () => []
  },
  signal: new AbortController().signal
})

describe("mixed host dispatch", () => {
  it("opens provider sessions for saved endpoints in ModelProviderSwitch", async () => {
    let sessionStreams = 0
    let rawStreams = 0
    let closed = 0
    const savedProvider: ModelProvider = {
      stream: async function* () {
        rawStreams += 1
        yield {
          _tag: MODEL_STREAM_ITEM_TAG.completed,
          message: {
            role: ROLE.assistant,
            content: "sse",
            reasoning_content: null,
            tool_calls: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 1, completion_tokens: 1 }
        }
      },
      openSession: () => ({
        stream: async function* () {
          sessionStreams += 1
          yield {
            _tag: MODEL_STREAM_ITEM_TAG.completed,
            message: {
              role: ROLE.assistant,
              content: "ws",
              reasoning_content: null,
              tool_calls: null
            },
            finish_reason: "stop",
            usage: { prompt_tokens: 1, completion_tokens: 1 }
          }
        },
        close: () => {
          closed += 1
        }
      })
    }

    const emptyHost: ModelHost = {
      models: [],
      defaults: { chatModelId: null, reasoningEfforts: {}, roles: {} }
    }
    const runtime = makeSettingsRuntime(emptyHost)
    const baseLayer = Layer.merge(
      Layer.succeed(
        ModelCatalog,
        ModelCatalog.of({
          catalog: () => Effect.succeed(runtime.catalog),
          runtime: () => Effect.succeed(runtime),
          installed: () => runtime,
          replaceHost: () => Effect.void
        })
      ),
      ModelProviderService.layer({ provider: undefined })
    )
    const switchLayer = ModelProviderSwitch.layer({
      route: { provider: undefined },
      host: { kind: MODEL_HOST_SOURCE.ready, host: emptyHost },
      refresh: undefined
    }).pipe(Layer.provideMerge(baseLayer))

    const route = await Effect.runPromise(
      Effect.gen(function* () {
        const switcher = yield* ModelProviderSwitch
        const models = yield* ModelProviderService
        yield* switcher.replaceServers([
          {
            provider: savedProvider,
            models: [
              {
                id: "openai/gpt-5.4",
                name: "GPT-5.4",
                provider: { id: "openai", name: "OpenAI" },
                reasoningEfforts: ["low", "medium", "high"],
                context: { hardLimit: 400_000, compactionTrigger: 300_000 }
              }
            ]
          }
        ])
        return models.current()
      }).pipe(Effect.provide(switchLayer))
    )

    expect(route?.provider.openSession).toBeDefined()
    const session = await route?.provider.openSession?.()
    expect(session).toBeDefined()
    if (session === undefined) return
    for await (const _ of await session.stream({
      messages: [{ role: ROLE.user, content: "hi" }],
      model: "openai/gpt-5.4",
      tools: [],
      deferredTools: [],
      toolChoice: ToolChoice.AUTO
    })) {
    }
    await session.close()
    expect(sessionStreams).toBe(1)
    expect(rawStreams).toBe(0)
    expect(closed).toBe(1)
  })
})

describe("interactive turn scoping", () => {
  it("classifies based on actual latest trigger rather than older human messages", () => {
    expect(
      isInteractiveTurnTrigger([
        {
          message_id: "m1",
          role: ROLE.user,
          created_at: "2026-01-01T00:00:00Z",
          content: "Hi"
        }
      ])
    ).toBe(true)

    expect(
      isInteractiveTurnTrigger([
        {
          message_id: "m1",
          role: ROLE.user,
          created_at: "2026-01-01T00:00:00Z",
          content: "Hi"
        },
        {
          message_id: "m2",
          role: ROLE.interaction,
          created_at: "2026-01-01T00:01:00Z",
          content: "Continue task"
        }
      ])
    ).toBe(false)

    expect(
      isInteractiveTurnTrigger([
        {
          message_id: "m1",
          role: ROLE.user,
          created_at: "2026-01-01T00:00:00Z",
          sent_from: CHAT_SENT_FROM.cli,
          content: "Hi from CLI"
        }
      ])
    ).toBe(false)
  })

  it("applies 1h cache TTL only when interactiveChat is true and closes provider sessions per turn", async () => {
    const requests: Array<ModelProviderRequest> = []
    let opens = 0
    let closes = 0
    const provider: ModelProvider = {
      stream: async function* (request) {
        requests.push(request)
        yield {
          _tag: MODEL_STREAM_ITEM_TAG.completed,
          message: {
            role: ROLE.assistant,
            content: "ok",
            reasoning_content: null,
            tool_calls: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 10, completion_tokens: 2 }
        }
      },
      openSession: () => {
        opens += 1
        return {
          stream: async function* (request) {
            requests.push(request)
            yield {
              _tag: MODEL_STREAM_ITEM_TAG.completed,
              message: {
                role: ROLE.assistant,
                content: "ok",
                reasoning_content: null,
                tool_calls: null
              },
              finish_reason: "stop",
              usage: { prompt_tokens: 10, completion_tokens: 2 }
            }
          },
          close: () => {
            closes += 1
          }
        }
      }
    }
    const runner = makeLoopChatRunner({ provider, toolset: emptyToolset })

    for await (const _ of runner(makeRunnerInput("live-1", true))) {
    }
    for await (const _ of runner(makeRunnerInput("live-1", true))) {
    }
    expect(requests[0]?.cacheTtl).toBe(CACHE_TTL.long)
    expect(requests[1]?.cacheTtl).toBe(CACHE_TTL.long)
    expect(opens).toBe(2)
    expect(closes).toBe(2)

    for await (const _ of runner(makeRunnerInput("agent-1", false))) {
    }
    expect(requests[2]?.cacheTtl).toBeUndefined()
    expect(opens).toBe(3)
    expect(closes).toBe(3)
  })
})

describe("server bubble buffering", () => {
  it("releases only complete bubbles, even across split markers and Markdown fences", () => {
    const buffer = makeTextBubbleBuffer()
    expect(buffer.push("msg", "First")).toEqual([])
    expect(buffer.push("msg", " answer.\n\nMore.\n<bub")).toEqual([])
    expect(buffer.push("msg", "ble/>")).toEqual([])
    expect(buffer.push("msg", "\n- One\n- Two")).toEqual(["First answer.\n\nMore.\n<bubble/>\n"])
    const code = "\n\n```md\n<bubble/>\n```\n"
    expect(buffer.push("msg", code)).toEqual([])
    expect(buffer.push("msg", "<bubble/>\nThird.\n<bubble/>\nLast")).toEqual([
      `- One\n- Two${code}<bubble/>\n`,
      "Third.\n<bubble/>\n"
    ])
    expect(buffer.flush("msg")).toBe("Last")
    expect(buffer.flushAll()).toEqual([])
  })

  it("holds one-bubble replies until the end and discards superseded text", () => {
    const buffer = makeTextBubbleBuffer()
    expect(buffer.push("old", "Discard me")).toEqual([])
    expect(buffer.push("note", "A <bubble/> inside prose.\n\n")).toEqual([])
    buffer.reset("old")
    expect(buffer.push("note", "[Plan](file:///tmp/plan.md)")).toEqual([])
    expect(buffer.flush("note")).toBe("A <bubble/> inside prose.\n\n[Plan](file:///tmp/plan.md)")
    expect(buffer.flushAll()).toEqual([])
  })

  it("delivers complete native bubbles before the turn ends and checkpoints identical text", async () => {
    const messages = ['First "answer" 👍', "Reason.\n\n- One\n- Two"]
    const raw = JSON.stringify({ messages })
    const answer = messages.join("\n<bubble/>\n")
    const requests: Array<ModelProviderRequest> = []
    const saved: Array<unknown> = []
    const remembered: Array<{ readonly name: string | undefined; readonly text: string | null }> =
      []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
      stream: async function* (request) {
        requests.push(request)
        const content = request.responseFormat ? raw : "Plain"
        for (const chunk of content.split("")) {
          yield { _tag: MODEL_STREAM_ITEM_TAG.textDelta, content: chunk }
        }
        const message = {
          role: ROLE.assistant,
          content,
          reasoning_content: null,
          tool_calls: null,
          output_parts: [{ type: "text", text: content, phase: "final_answer" }],
          provider_state: { original: content }
        } as const
        yield { _tag: MODEL_STREAM_ITEM_TAG.outputItemReady, message }
        yield {
          _tag: MODEL_STREAM_ITEM_TAG.completed,
          model: request.model,
          message,
          finish_reason: "stop",
          usage: { prompt_tokens: 10, completion_tokens: 8 }
        }
      }
    }
    const runner = makeLoopChatRunner({
      provider,
      toolset: emptyToolset,
      onRequestComplete: ({ request, response }) => {
        remembered.push({ name: request.responseFormat?.name, text: response.message.content })
      },
      systemPrompt: (_tools, replyMode) => (replyMode === "messages" ? "Structured" : "Plain")
    })
    const mapper = makeLoopEventMapper("msg-live", "run-live", [], { bufferBubbles: true })
    const deltas: Array<string> = []
    for await (const event of runner({
      ...makeRunnerInput("live", true),
      checkpointMessages: async (items) => {
        saved.push(...items.filter((item) => item.role === ROLE.assistant))
      }
    })) {
      if (!("_tag" in event)) {
        expect(event.text).toBe(answer)
        continue
      }
      if (event._tag === AGENT_EVENT_TAG.textEnded) {
        expect(deltas).toEqual([`${messages[0]}\n<bubble/>\n`])
      }
      for (const emitted of mapper.map(event).flat()) {
        if (emitted.type === "TEXT_MESSAGE_CONTENT") deltas.push(emitted.delta)
      }
    }
    expect(requests[0]?.responseFormat?.name).toBe("desktop_reply")
    expect(requests[0]?.messages[0]?.content).toBe("Structured")
    expect(remembered).toEqual([{ name: undefined, text: answer }])
    expect(deltas).toEqual([`${messages[0]}\n<bubble/>\n`, messages[1]])
    expect(deltas.join("")).toBe(answer)
    expect(saved).toContainEqual(
      expect.objectContaining({
        content: answer,
        output_parts: [
          expect.objectContaining({ type: "text", text: answer, phase: "final_answer" })
        ],
        provider_state: { original: raw }
      })
    )
    for await (const _ of runner(makeRunnerInput("worker", false))) {
    }
    expect(requests[1]?.responseFormat).toBeUndefined()
    expect(requests[1]?.messages[0]?.content).toBe("Plain")
  })

  it("keeps streamed progress and answer records when only the explicit answer is returned", () => {
    const mapper = makeLoopEventMapper("progress", "run")
    for (const [message_id, content, phase] of [
      ["progress", "Processing.", "commentary"],
      ["answer", "All done.", "final_answer"]
    ] as const) {
      mapper.map({ _tag: AGENT_EVENT_TAG.textEnded, message_id, content })
      mapper.map({ _tag: AGENT_EVENT_TAG.textPhaseResolved, message_id, phase })
    }
    expect(mapper.finalText("progress", "All done.")).toEqual([])
    expect(mapper.hasEnded("answer")).toBe(true)
  })

  it("flushes only the unfinished bubble once on abort", () => {
    const mapper = makeLoopEventMapper("msg-1", "run-1", [], { bufferBubbles: true })
    const deltas: Array<string> = []
    for (const piece of ["Hello ", "world.\n<bub", "ble/>\nSecond", " bubble.\n<"]) {
      for (const event of mapper
        .map({
          _tag: AGENT_EVENT_TAG.textDelta,
          message_id: "msg-1",
          content: piece
        })
        .flat()) {
        if (event.type === "TEXT_MESSAGE_CONTENT") deltas.push(event.delta)
      }
    }
    expect(deltas).toEqual(["Hello world.\n<bubble/>\n"])
    expect(mapper.flushPending().flat()).toContainEqual({
      type: "TEXT_MESSAGE_CONTENT",
      message_id: "msg-1",
      delta: "Second bubble.\n<"
    })
    expect(mapper.flushPending()).toEqual([])
  })
})

describe("structured chat delivery", () => {
  const request: ModelProviderRequest = {
    model: "test",
    messages: [],
    renderInteraction: () => "",
    tools: [],
    deferredTools: [],
    toolChoice: ToolChoice.AUTO
  }
  const delta = (content: string) => ({ _tag: MODEL_STREAM_ITEM_TAG.textDelta, content }) as const
  const message = (content: string) =>
    ({
      role: ROLE.assistant,
      content,
      reasoning_content: null,
      tool_calls: null
    }) as const

  it("keeps plain progress and resets incomplete JSON at a retry and a message boundary", async () => {
    const progress = {
      _tag: MODEL_STREAM_ITEM_TAG.outputItemReady,
      message: message("Checking.")
    } as const
    const retry = {
      _tag: MODEL_STREAM_ITEM_TAG.providerStreamRetry,
      attempt: 2,
      maxAttempts: 3
    } as const
    const completion = {
      _tag: MODEL_STREAM_ITEM_TAG.completed,
      usage: { completion_tokens: 5 },
      model: request.model,
      finish_reason: "length"
    } as const
    const partial = '{"messages":["Done.","A\\nB'
    const run = withStructuredReplies(() => [
      delta("Checking."),
      progress,
      delta('{"messages":["Old'),
      retry,
      delta('{"messages":["Done."'),
      delta(',"A\\nB'),
      { ...completion, message: message(partial) }
    ])
    expect(await Array.fromAsync(await run(request))).toEqual([
      delta("Checking."),
      progress,
      delta("Old"),
      retry,
      delta("Done."),
      delta("\n<bubble/>\nA\nB"),
      { ...completion, message: message("Done.\n<bubble/>\nA\nB") }
    ])
  })

  it("leaves an explicit format and text untouched even when it has a messages field", async () => {
    const explicit = {
      ...request,
      responseFormat: { name: "analysis", schema: { type: "object" } }
    }
    const events = [delta('{"messages":["Exact output."]}')]
    const run = withStructuredReplies((received) => {
      expect(received).toEqual(explicit)
      return events
    })
    expect(await Array.fromAsync(await run(explicit))).toEqual(events)
  })
})

describe("post-reply proactive compaction", () => {
  it("promotes both warm-read and cold-write interactive chats near compactionTrigger", () => {
    const queue = new IdleCompactionQueue({
      delayMs: 4 * 60_000,
      postReplyDelayMs: 1_000,
      minInputTokens: () => 64_000,
      proactiveMinInputTokens: () => 144_000
    })
    const wake = vi.fn()
    queue.onWake(wake)

    const request: ModelProviderRequest = {
      messages: [{ role: ROLE.user, content: "hi" }],
      model: "claude-sonnet-5-5",
      tools: [],
      deferredTools: [],
      toolChoice: ToolChoice.AUTO,
      cacheScope: "chat-1"
    }
    const provider: ModelProvider = {
      stream: async function* () {
        yield {
          _tag: MODEL_STREAM_ITEM_TAG.completed,
          message: {
            role: ROLE.assistant,
            content: "ok",
            reasoning_content: null,
            tool_calls: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 100, completion_tokens: 10 }
        }
      }
    }

    queue.remember({
      sessionId: "below-threshold",
      provider,
      request,
      startedAt: Date.now(),
      response: {
        _tag: MODEL_STREAM_ITEM_TAG.completed,
        message: { role: ROLE.assistant, content: "ok", reasoning_content: null, tool_calls: null },
        finish_reason: "stop",
        usage: { prompt_tokens: 10_000, completion_tokens: 500, cache_read_tokens: 70_000 }
      }
    })
    expect(queue.promoteAfterReply("below-threshold")).toBe(false)

    queue.remember({
      sessionId: "cold-near-threshold",
      provider,
      request,
      startedAt: Date.now(),
      response: {
        _tag: MODEL_STREAM_ITEM_TAG.completed,
        message: { role: ROLE.assistant, content: "ok", reasoning_content: null, tool_calls: null },
        finish_reason: "stop",
        usage: { prompt_tokens: 5_000, completion_tokens: 1_000, cache_write_tokens: 140_000 }
      }
    })
    expect(queue.promoteAfterReply("cold-near-threshold")).toBe(true)
    expect(wake).toHaveBeenCalledTimes(1)
  })
})
