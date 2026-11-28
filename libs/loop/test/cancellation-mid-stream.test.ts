import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import {
  makeAgent,
  type AgentStreamEvent,
  type ChatMessage,
  type ModelProviderRequest,
  type ModelStreamItem,
  type ToolCallRequest,
  type ToolEntry,
  type Toolset,
  MODEL_PROVIDER_PROTOCOL
} from "../src/index.js"
import { deferred } from "./kit.js"

const response = (
  options: {
    content?: string | null
    finishReason?: "stop" | "tool_calls"
    toolCalls?: ReadonlyArray<{ id: string; name: string }>
  } = {}
) => ({
  model: "test-model",
  _tag: "Completed" as const,
  message: {
    role: ROLE.assistant,
    content: options.content ?? null,
    tool_calls: (options.toolCalls ?? []).map((call) => ({
      id: call.id,
      type: "function" as const,
      function: { name: call.name, arguments: "{}" }
    })),
    reasoning_content: null
  },
  finish_reason: options.finishReason ?? ("stop" as const),
  usage: { prompt_tokens: 1, completion_tokens: 1 }
})

const tool = (name: string): ToolEntry => ({
  description: name,
  parameters: { type: "object", properties: {} },
  meta: { name, host: { display_name: name } }
})

describe("cancellation mid-stream", () => {
  it("aborts an in-flight provider: AbortError, aborted req.signal, onFinish still runs", async () => {
    const started = deferred()
    let providerSignal: AbortSignal | undefined
    const provider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL as const,
      stream: ({ signal }: ModelProviderRequest) => {
        providerSignal = signal
        started.resolve()
        return (async function* () {
          yield { _tag: "TextDelta" as const, content: "partial" }
          await new Promise(() => undefined)
        })()
      }
    }
    let finishes = 0
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider,
        toolset: {
          entries: () => [],
          loadedNames: () => new Set<string>(),
          load: () => undefined,
          execute: () => ({ content: "unused", preview: "unused" })
        },
        hooks: {
          onFinish: () => {
            finishes += 1
          }
        }
      }
    )
    const controller = new AbortController()
    const run = agent.run([{ role: ROLE.user, content: "hello" }], { signal: controller.signal })
    await started.promise
    controller.abort()

    await expect(run).rejects.toMatchObject({ name: "AbortError" })
    expect(providerSignal?.aborted).toBe(true)
    expect(finishes).toBe(1)
  })

  it("never executes queued calls after cancellation when the active call releases its locks", async () => {
    const started = deferred()
    const release = deferred()
    const executed: string[] = []
    let activeSignal: AbortSignal | undefined
    const agent = makeAgent(
      { model: "test-model", maxToolConcurrency: 2 },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          stream: () => [
            response({
              finishReason: "tool_calls",
              toolCalls: [
                { id: "active", name: "write" },
                { id: "group_waiter", name: "write" },
                { id: "permit_waiter", name: "write" }
              ]
            })
          ]
        },
        toolset: {
          entries: () => [{ ...tool("write"), meta: { name: "write", changes_state: true } }],
          loadedNames: () => new Set(),
          load: () => {},
          execute: async (request) => {
            executed.push(request.toolCallId)
            activeSignal = request.signal
            started.resolve()
            await release.promise
            return { content: "finished", preview: "finished" }
          }
        }
      }
    )
    const controller = new AbortController()
    const running = agent.run([{ role: ROLE.user, content: "go" }], { signal: controller.signal })
    await started.promise
    controller.abort()
    try {
      await expect(running).rejects.toMatchObject({ name: "AbortError" })
      expect(activeSignal?.aborted).toBe(true)
    } finally {
      release.resolve()
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    expect(executed).toEqual(["active"])
  })

  it("settles an interrupted tool batch as cancelled even when a tool throws a plain error on abort", async () => {
    const started = deferred()
    let startedCount = 0
    const toolset: Toolset = {
      entries: () => [tool("throws_on_abort"), tool("hangs")],
      loadedNames: () => new Set<string>(),
      load: () => undefined,
      execute: (request: ToolCallRequest) => {
        startedCount += 1
        if (startedCount === 2) started.resolve()
        if (request.name === "throws_on_abort") {
          return new Promise((_resolve, reject) => {
            request.signal?.addEventListener("abort", () => reject(new Error("boom")), {
              once: true
            })
          })
        }
        return new Promise(() => undefined)
      }
    }
    let finishMessages: ReadonlyArray<ChatMessage> = []
    let finishes = 0
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL as const,
          stream: () => [
            response({
              finishReason: "tool_calls",
              toolCalls: [
                { id: "t1", name: "throws_on_abort" },
                { id: "t2", name: "hangs" }
              ]
            })
          ]
        },
        toolset,
        hooks: {
          onFinish: (_text, _steps, messages) => {
            finishes += 1
            finishMessages = messages
          }
        }
      }
    )

    const controller = new AbortController()
    const events: AgentStreamEvent[] = []
    const consume = (async () => {
      for await (const event of agent.stream([{ role: ROLE.user, content: "go" }], {
        signal: controller.signal
      })) {
        events.push(event)
      }
    })()
    await started.promise
    controller.abort()
    await expect(consume).rejects.toMatchObject({ name: "AbortError" })

    expect(finishes).toBe(1)
    for (const id of ["t1", "t2"]) {
      expect(finishMessages).toContainEqual(
        expect.objectContaining({
          role: ROLE.tool,
          tool_call_id: id,
          content: "Tool call cancelled."
        })
      )
    }
    expect(events.some((event) => "_tag" in event && event._tag === "ToolCompleted")).toBe(false)
  })
})

describe("stopping a streaming reply", () => {
  const stopAfter = async (
    items: ReadonlyArray<ModelStreamItem>,
    toolset: Toolset = {
      entries: () => [],
      loadedNames: () => new Set<string>(),
      load: () => undefined,
      execute: () => ({ content: "unused", preview: "unused" })
    },
    ready: Promise<void> = Promise.resolve()
  ): Promise<ReadonlyArray<ChatMessage>> => {
    const streamed = deferred()
    let finished: ReadonlyArray<ChatMessage> = []
    let minted = 0
    const agent = makeAgent(
      { model: "test-model", mintMessageId: (kind) => `${kind}-${(minted += 1)}` },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          stream: () =>
            (async function* () {
              yield* items
              streamed.resolve()
              await new Promise(() => undefined)
            })()
        },
        toolset,
        hooks: {
          onFinish: (_text, _steps, messages) => {
            finished = messages
          }
        }
      }
    )
    const controller = new AbortController()
    const run = agent.run([{ role: ROLE.user, content: "hello" }], { signal: controller.signal })
    await streamed.promise
    await ready
    await new Promise<void>((resolve) => setImmediate(resolve))
    controller.abort()
    await expect(run).rejects.toMatchObject({ name: "AbortError" })
    return finished
  }

  it("keeps the text and reasoning written so far as a stopped reply", async () => {
    const messages = await stopAfter([
      { _tag: "ReasoningDelta", content: "thinking" },
      { _tag: "TextDelta", content: "Half an " },
      { _tag: "TextDelta", content: "answer" }
    ])
    expect(messages).toEqual([
      { role: ROLE.user, content: "hello" },
      {
        message_id: "text-1",
        client_id: "text-1",
        role: ROLE.assistant,
        content: "Half an answer",
        reasoning_content: "thinking",
        output_parts: [
          { type: "reasoning", text: "thinking" },
          { type: "text", text: "Half an answer" }
        ],
        stopped: true
      }
    ])
  })

  it("keeps nothing when stopped before any output", async () => {
    expect(await stopAfter([])).toEqual([{ role: ROLE.user, content: "hello" }])
  })

  it("closes a running tool call and drops one still being written", async () => {
    const started = deferred()
    const messages = await stopAfter(
      [
        {
          _tag: "OutputItemReady",
          message: {
            role: ROLE.assistant,
            content: null,
            reasoning_content: null,
            tool_calls: [
              { id: "call-1", type: "function", function: { name: "wait", arguments: "{}" } }
            ]
          }
        },
        { _tag: "TextDelta", content: "Still going" },
        { _tag: "ToolCallDelta", index: 1, tool_id: "call-2", name: "wait", arguments_delta: "{" }
      ],
      {
        entries: () => [tool("wait")],
        loadedNames: () => new Set<string>(),
        load: () => undefined,
        execute: () => {
          started.resolve()
          return new Promise(() => undefined)
        }
      },
      started.promise
    )
    expect(messages).toEqual([
      { role: ROLE.user, content: "hello" },
      expect.objectContaining({
        role: ROLE.assistant,
        tool_calls: [expect.objectContaining({ id: "call-1" })]
      }),
      {
        message_id: "text-2",
        client_id: "text-2",
        role: ROLE.assistant,
        content: "Still going",
        output_parts: [{ type: "text", text: "Still going" }],
        stopped: true
      },
      {
        message_id: expect.any(String),
        role: ROLE.tool,
        tool_call_id: "call-1",
        content: "Tool call cancelled."
      }
    ])
  })
})
