import {
  AGENT_EVENT_TAG,
  CACHE_TTL,
  MODEL_STREAM_ITEM_TAG,
  ToolChoice,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelProviderSession,
  type Toolset
} from "@arden-hq/loop"
import { CHAT_SENT_FROM } from "@arden-hq/protocol/chat"
import { APPROVAL_MODE } from "@arden-hq/protocol/permissions"
import { ROLE } from "@arden-hq/std/message-vocabulary"
import { Effect, Layer } from "effect"
import { describe, expect, it, vi } from "vitest"
import { makeLoopEventMapper } from "../src/chat/loop-events.js"
import { makeLoopChatRunner } from "../src/chat/loop-runner.js"
import { makeProviderSessionPool } from "../src/chat/provider-session-pool.js"
import { isInteractiveTurnTrigger } from "../src/chat/run-driver-support.js"
import type { ChatRunnerInput } from "../src/chat/runner-contract.js"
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

describe("provider session pool and mixed host dispatch", () => {
  it("reuses idle sessions per chat and closes in-use leases invalidated by eviction or closeAll", async () => {
    const pool = makeProviderSessionPool({ idleTtlMs: 60_000, maxIdleSessions: 2 })
    const closed: Array<number> = []
    let nextId = 0
    const makeProvider = (): {
      readonly provider: ModelProvider
      readonly open: () => ModelProviderSession
    } => {
      const open = (): ModelProviderSession => {
        const id = ++nextId
        return {
          stream: async function* () {
            yield {
              _tag: MODEL_STREAM_ITEM_TAG.completed,
              message: {
                role: ROLE.assistant,
                content: `s-${id}`,
                reasoning_content: null,
                tool_calls: null
              },
              finish_reason: "stop",
              usage: { prompt_tokens: 1, completion_tokens: 1 }
            }
          },
          close: () => {
            closed.push(id)
          }
        }
      }
      return {
        open,
        provider: {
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
              usage: { prompt_tokens: 1, completion_tokens: 1 }
            }
          },
          openSession: open
        }
      }
    }

    const a = makeProvider()
    const b = makeProvider()

    const first = await pool.acquire({ sessionId: "chat-1", provider: a.provider, open: a.open })
    await first.release({ reusable: true })
    expect(pool.size()).toBe(1)

    const second = await pool.acquire({ sessionId: "chat-1", provider: a.provider, open: a.open })
    expect(second.session).toBe(first.session)
    pool.evictOtherProviders(b.provider)
    await second.release({ reusable: true })
    expect(closed).toEqual([1])
    expect(pool.size()).toBe(0)

    const third = await pool.acquire({ sessionId: "chat-1", provider: b.provider, open: b.open })
    pool.closeAll()
    await third.release({ reusable: true })
    expect(closed).toEqual([1, 2])
    expect(pool.size()).toBe(0)
  })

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

  it("applies 1h cache TTL and session pooling only when interactiveChat is true", async () => {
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
    const sessionPool = makeProviderSessionPool({ idleTtlMs: 60_000 })
    const runner = makeLoopChatRunner({ provider, sessionPool, toolset: emptyToolset })

    for await (const _ of runner(makeRunnerInput("live-1", true))) {
    }
    for await (const _ of runner(makeRunnerInput("live-1", true))) {
    }
    expect(requests[0]?.cacheTtl).toBe(CACHE_TTL.long)
    expect(opens).toBe(1)
    expect(closes).toBe(0)

    for await (const _ of runner(makeRunnerInput("agent-1", false))) {
    }
    expect(requests[2]?.cacheTtl).toBeUndefined()
    expect(opens).toBe(2)
    expect(closes).toBe(1)

    sessionPool.closeAll()
    expect(closes).toBe(2)
  })
})

describe("server paragraph bubble buffering", () => {
  it("emits complete top-level bubbles without mid-block streaming on lists, headings, fences, or incomplete lines", () => {
    const buffer = makeTextBubbleBuffer()

    expect(buffer.push("m1", "First ")).toEqual([])
    expect(buffer.push("m1", "paragraph.\n")).toEqual([])
    expect(buffer.push("m1", "\n- Item 1\n- Item 2\n\n")).toEqual(["First paragraph.\n\n"])
    expect(buffer.push("m1", "Closing paragraph.\n")).toEqual(["- Item 1\n- Item 2\n\n"])
    expect(buffer.flush("m1")).toBe("Closing paragraph.\n")

    expect(buffer.push("m2", "## Title\n\n")).toEqual([])
    expect(buffer.push("m2", "Body.\n\n")).toEqual(["## Title\n\nBody.\n\n"])
    expect(buffer.flush("m2")).toBe("")

    expect(buffer.push("m3", "```ts\nconst a = 1\n\n")).toEqual([])
    expect(buffer.push("m3", "const b = 2\n```\n\n")).toEqual([
      "```ts\nconst a = 1\n\nconst b = 2\n```\n\n"
    ])
    expect(buffer.flush("m3")).toBe("")

    expect(buffer.push("m4", "Line one.\n#")).toEqual([])
    expect(buffer.push("m4", "hashtag text.\n\n")).toEqual(["Line one.\n#hashtag text.\n\n"])
    expect(buffer.flush("m4")).toBe("")
  })

  it("flushes trailing buffered text cleanly on textEnded and on abort via flushPending", () => {
    const mapper = makeLoopEventMapper("msg-1", "run-1", [], { bufferBubbles: true })
    const deltas: Array<string> = []
    for (const piece of ["Hello ", "world.\n\n", "Second ", "bubble."]) {
      for (const batch of mapper.map({
        _tag: AGENT_EVENT_TAG.textDelta,
        message_id: "msg-1",
        content: piece
      })) {
        for (const event of batch) {
          if (event.type === "TEXT_MESSAGE_CONTENT") deltas.push(event.delta)
        }
      }
    }
    expect(deltas).toEqual(["Hello world.\n\n"])

    for (const batch of mapper.flushPending()) {
      for (const event of batch) {
        if (event.type === "TEXT_MESSAGE_CONTENT") deltas.push(event.delta)
      }
    }
    expect(deltas).toEqual(["Hello world.\n\n", "Second bubble."])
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
