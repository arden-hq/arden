import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import { makeAgent } from "../src/index.js"

import type { ModelProviderRequest } from "../src/contracts/index.js"
import { makeOpenAiResponsesProvider } from "../src/providers/openai-responses/provider.js"
import { collect, completionOf, recordOf, recordsOf } from "./kit.js"
import {
  baseRequest,
  makeTransport,
  simpleCompleted,
  sseResponse,
  staticAuth,
  toolCall
} from "./openai-responses-kit.js"

describe("OpenAI Responses provider", () => {
  it("lets the answer check recover an explicit blank final after commentary", async () => {
    const replies = [
      {
        ...simpleCompleted,
        output: [
          {
            ...simpleCompleted.output[0],
            id: "msg-progress",
            phase: "commentary",
            content: [{ type: "output_text", text: "Checking." }]
          },
          {
            ...simpleCompleted.output[0],
            id: "msg-blank",
            phase: "final_answer",
            content: [{ type: "output_text", text: "" }]
          }
        ]
      },
      simpleCompleted
    ]
    const transport = makeTransport(
      replies.map(
        (response) => () =>
          sseResponse((control) => {
            control.send({ type: "response.completed", response })
            control.end()
          })
      )
    )
    const checked: string[] = []
    const result = await makeAgent(
      { model: "gpt-5.4" },
      {
        provider: makeOpenAiResponsesProvider({ auth: staticAuth, fetch: transport.fetchImpl }),
        toolset: {
          entries: () => [],
          loadedNames: () => new Set(),
          load: () => {},
          execute: () => ({ content: "", preview: "" })
        },
        hooks: {
          checkFinalText: (text) => {
            checked.push(text)
            return text.length === 0 ? "Give the final answer." : undefined
          }
        }
      }
    ).run([{ role: ROLE.user, content: "Check the receipt." }])
    expect(checked).toEqual([""])
    expect(transport.requests).toHaveLength(2)
    expect(result.text).toBe("Recovered.")
    expect(result.messages.some((message) => message.content === "Checking.")).toBe(true)
  })

  it("maps deltas, function-call args, and usage without double-counting cache reads or writes", async () => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.reasoning_summary_text.delta",
            output_index: 0,
            delta: "Thin"
          })
          control.send({
            type: "response.reasoning_text.delta",
            output_index: 0,
            delta: "king."
          })
          control.send({
            type: "response.output_item.added",
            output_index: 1,
            item: {
              type: "function_call",
              id: "fc-1",
              call_id: "call-1",
              name: "weather",
              arguments: "",
              status: "in_progress"
            }
          })
          control.send({
            type: "response.function_call_arguments.delta",
            output_index: 1,
            delta: '{"city":'
          })
          control.send({
            type: "response.function_call_arguments.delta",
            output_index: 1,
            delta: '"Yerevan"}'
          })
          control.send({
            type: "response.function_call_arguments.done",
            output_index: 1,
            name: "weather"
          })
          control.send({
            type: "response.output_text.delta",
            output_index: 2,
            delta: "Do"
          })
          control.send({
            type: "response.refusal.delta",
            output_index: 2,
            delta: "ne."
          })
          control.send({
            type: "response.completed",
            response: {
              id: "resp-map",
              output: [
                {
                  type: "function_call",
                  id: "fc-1",
                  call_id: "call-1",
                  name: "weather",
                  arguments: '{"city":"Yerevan"}',
                  status: "completed"
                },
                {
                  id: "msg-map",
                  type: "message",
                  role: ROLE.assistant,
                  content: [{ type: "output_text", text: "Done." }],
                  status: "completed"
                }
              ],
              usage: {
                input_tokens: 20,
                input_tokens_details: {
                  cached_tokens: 8,
                  cache_write_tokens: 4
                },
                output_tokens: 5
              }
            }
          })
          control.end()
        })
    ])

    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl
    })
    const items = await collect(provider.stream(baseRequest))

    expect(transport.requests[0]?.headers).toMatchObject({
      authorization: "Bearer token-1"
    })
    const deltas = (tag: "ReasoningDelta" | "TextDelta") =>
      items.flatMap((item) => (item._tag === tag ? [item.content] : []))
    expect(deltas("ReasoningDelta").join("")).toBe("Thinking.")
    expect(deltas("TextDelta").join("")).toBe("Done.")
    expect(
      items
        .flatMap((item) => (item._tag === "ToolCallDelta" ? [item.arguments_delta ?? ""] : []))
        .join("")
    ).toBe('{"city":"Yerevan"}')
    const final = completionOf(items)
    expect(final.usage).toEqual({
      prompt_tokens: 8,
      completion_tokens: 5,
      cache_read_tokens: 8,
      cache_write_tokens: 4
    })
    expect(final.finish_reason).toBe("tool_calls")
    expect(final.message.tool_calls).toEqual([
      {
        id: "call-1",
        type: "function",
        function: { name: "weather", arguments: '{"city":"Yerevan"}' }
      }
    ])
    expect(final.message.content).toBe("Done.")
  })

  it("reports no spend for a Codex response, so a run's cost stays unknown, not 0", async () => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.completed",
            response: simpleCompleted
          })
          control.end()
        })
    ])
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl
    })
    const result = await makeAgent(
      { model: "gpt-5.4" },
      {
        provider,
        toolset: {
          entries: () => [],
          loadedNames: () => new Set(),
          load: () => {},
          execute: () => ({ content: "", preview: "" })
        }
      }
    ).run([{ role: ROLE.user, content: "Hi." }])
    expect(result.usage).toEqual({
      prompt_tokens: 3,
      completion_tokens: 2,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cost: undefined
    })
  })

  it("carries the spend a Responses route reports in usage, as OpenRouter's Responses API does", async () => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.completed",
            response: {
              ...simpleCompleted,
              usage: { ...simpleCompleted.usage, cost: 0.0007 }
            }
          })
          control.end()
        })
    ])
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl
    })
    expect(completionOf(await collect(provider.stream(baseRequest))).usage).toEqual({
      prompt_tokens: 3,
      completion_tokens: 2,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cost: 0.0007
    })
  })

  it("hands a tool its arguments without the citation markers a model wrote into them", async () => {
    const cited =
      '{"message":"Verified: Sep 7 2026. \uE200cite\uE202turn654819fetch1\uE202turn909470fetch0\uE201"}'
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.completed",
            response: {
              id: "resp-cite",
              output: [
                {
                  type: "function_call",
                  id: "fc-1",
                  call_id: "call-1",
                  name: "agent_message",
                  arguments: cited,
                  status: "completed"
                }
              ],
              usage: {
                input_tokens: 3,
                input_tokens_details: { cached_tokens: 0 },
                output_tokens: 2
              }
            }
          })
          control.end()
        })
    ])
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl
    })
    const final = completionOf(await collect(provider.stream(baseRequest)))
    expect(final.message.tool_calls).toEqual([
      {
        id: "call-1",
        type: "function",
        function: {
          name: "agent_message",
          arguments: '{"message":"Verified: Sep 7 2026. "}'
        }
      }
    ])
  })

  it("retries a pre-emission 401 exactly once with forceRefresh, then fails closed", async () => {
    const unauthorized = () =>
      new Response(JSON.stringify({ error: { message: "expired" } }), {
        status: 401,
        headers: { "content-type": "application/json" }
      })
    const transport = makeTransport([unauthorized, unauthorized])

    const provider = makeOpenAiResponsesProvider({
      fetch: transport.fetchImpl,
      auth: {
        headers: async ({ forceRefresh }) => ({
          authorization: forceRefresh === true ? "Bearer refreshed" : "Bearer stale"
        })
      }
    })

    await expect(collect(provider.stream(baseRequest))).rejects.toMatchObject({
      code: "provider_auth"
    })
    expect(transport.requests).toHaveLength(2)
    expect(transport.requests[0]?.headers).toMatchObject({
      authorization: "Bearer stale"
    })
    expect(transport.requests[1]?.headers).toMatchObject({
      authorization: "Bearer refreshed"
    })
  })

  it("retries a post-emission transport failure, yielding ProviderStreamRetry with attempt/delay before re-streaming", async () => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.output_text.delta",
            output_index: 0,
            delta: "Partial"
          })
          setTimeout(() => control.destroy(), 5)
        }),
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.completed",
            response: simpleCompleted
          })
          control.end()
        })
    ])

    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl
    })
    const items = await collect(provider.stream(baseRequest))

    expect(transport.requests).toHaveLength(2)
    expect(items[0]).toEqual({ _tag: "TextDelta", content: "Partial" })
    expect(items[1]).toEqual({
      _tag: "ProviderStreamRetry",
      attempt: 1,
      maxAttempts: expect.any(Number),
      delayMs: expect.any(Number),
      reason: expect.any(String)
    })
    expect(completionOf(items).message.content).toBe("Recovered.")
  })

  it("does not retry known terminal response failures", async () => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.failed",
            response: {
              error: {
                code: "context_length_exceeded",
                message: "Your input exceeds the context window."
              }
            }
          })
          control.end()
        })
    ])

    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl,
      maxAttempts: 2
    })

    await expect(collect(provider.stream(baseRequest))).rejects.toMatchObject({
      code: "context_length_exceeded"
    })
    expect(transport.requests).toHaveLength(1)
  })

  it("puts developer context and user steering after the tool outputs of the calls they interrupt", async () => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.completed",
            response: simpleCompleted
          })
          control.end()
        })
    ])
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl
    })
    const request: ModelProviderRequest = {
      ...baseRequest,
      messages: [
        { role: ROLE.user, content: "Check both." },
        {
          role: ROLE.assistant,
          content: "",
          tool_calls: [toolCall("call-first"), toolCall("call-second")]
        },
        {
          role: ROLE.tool,
          tool_call_id: "call-first",
          content: "First output"
        },
        { role: ROLE.developer, content: "Current run context" },
        {
          role: ROLE.user,
          client_id: "tool-media:call-first",
          content: "Ordinary user text"
        },
        {
          role: ROLE.tool,
          tool_call_id: "call-second",
          content: "Second output"
        }
      ]
    }

    await collect(provider.stream(request))
    const input = recordsOf(recordOf(transport.requests[0]?.body).input)
    expect(input.slice(-4)).toEqual([
      {
        type: "function_call_output",
        call_id: "call-first",
        output: "First output",
        status: "completed"
      },
      {
        type: "function_call_output",
        call_id: "call-second",
        output: "Second output",
        status: "completed"
      },
      {
        type: "message",
        role: ROLE.developer,
        content: [{ type: "input_text", text: "Current run context" }]
      },
      { role: ROLE.user, content: "Ordinary user text" }
    ])
  })

  it("maps fast to priority and ultrafast to ultrafast on the wire and reads served service_tier", async () => {
    const completedWithTier = (tier: string) => () =>
      sseResponse((control) => {
        control.send({
          type: "response.completed",
          response: {
            id: `resp-${tier}`,
            service_tier: tier,
            output: [
              {
                id: `msg-${tier}`,
                type: "message",
                role: ROLE.assistant,
                content: [{ type: "output_text", text: "ok" }],
                status: "completed"
              }
            ],
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
              output_tokens: 2
            }
          }
        })
        control.end()
      })

    const transport = makeTransport([
      completedWithTier("default"),
      completedWithTier("priority"),
      completedWithTier("ultrafast")
    ])
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl
    })

    const standardItems = await collect(provider.stream(baseRequest))
    const fastItems = await collect(provider.stream({ ...baseRequest, serviceTier: "fast" }))
    const ultrafastItems = await collect(
      provider.stream({ ...baseRequest, serviceTier: "ultrafast" })
    )

    expect(recordOf(transport.requests[0]?.body).service_tier).toBeUndefined()
    expect(recordOf(transport.requests[1]?.body).service_tier).toBe("priority")
    expect(recordOf(transport.requests[2]?.body).service_tier).toBe("ultrafast")
    expect(completionOf(standardItems).service_tier).toBe("default")
    expect(completionOf(fastItems).service_tier).toBe("priority")
    expect(completionOf(ultrafastItems).service_tier).toBe("ultrafast")
  })

  it("pins turnStateHeader once per openSession across WebSocket client_metadata and reconnects, and resets on the next session", async () => {
    const connectHeaders: Array<Readonly<Record<string, string>>> = []
    const sentFrames: Array<Readonly<Record<string, unknown>>> = []
    let socketIndex = 0

    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      transport: () => "websocket",
      cacheScopeHeader: "session-id",
      turnStateHeader: "x-codex-turn-state",
      connectWebSocket: async ({ headers }) => {
        connectHeaders.push(headers)
        const current = ++socketIndex
        let closed = false
        let wake: (() => void) | undefined
        const queue: Array<unknown> = []
        let frameCount = 0
        return {
          isClosed: () => closed,
          close: () => {
            closed = true
            wake?.()
          },
          send: (event) => {
            frameCount += 1
            sentFrames.push(event)
            if (current === 1 && frameCount === 1) {
              queue.push({
                type: "response.metadata",
                headers: { "x-codex-turn-state": "ts-turn-1" }
              })
            } else if (current === 1 && frameCount === 2) {
              queue.push({
                type: "response.metadata",
                headers: { "x-codex-turn-state": "ts-should-be-ignored" }
              })
            }
            const id = `resp-${current}-${frameCount}`
            queue.push(
              { type: "response.created", response: { id } },
              {
                type: "response.completed",
                response: {
                  id,
                  status: "completed",
                  output: [
                    {
                      id: `msg-${id}`,
                      type: "message",
                      role: ROLE.assistant,
                      content: [{ type: "output_text", text: "ok" }],
                      status: "completed"
                    }
                  ],
                  usage: {
                    input_tokens: 10,
                    input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
                    output_tokens: 2
                  }
                }
              }
            )
            if (current === 1 && frameCount === 2) {
              closed = true
            }
            wake?.()
          },
          events: {
            async *[Symbol.asyncIterator]() {
              while (!closed || queue.length > 0) {
                if (queue.length > 0) {
                  yield queue.shift()
                  continue
                }
                await new Promise<void>((resolve) => {
                  wake = resolve
                })
              }
            }
          }
        }
      }
    })

    const session1 = await provider.openSession?.()
    if (session1 === undefined) throw new Error("Expected openSession")
    try {
      await collect(session1.stream({ ...baseRequest, cacheScope: "sess-1" }))
      await collect(session1.stream({ ...baseRequest, cacheScope: "sess-1" }))
      await collect(session1.stream({ ...baseRequest, cacheScope: "sess-1" }))
    } finally {
      await session1.close()
    }

    const session2 = await provider.openSession?.()
    if (session2 === undefined) throw new Error("Expected second openSession")
    try {
      await collect(session2.stream({ ...baseRequest, cacheScope: "sess-1" }))
    } finally {
      await session2.close()
    }

    expect(connectHeaders.map((h) => h["session-id"])).toEqual(["sess-1", "sess-1", "sess-1"])
    expect(connectHeaders.map((h) => h["x-codex-turn-state"])).toEqual([
      undefined,
      "ts-turn-1",
      undefined
    ])
    expect(sentFrames.map((f) => f["client_metadata"])).toEqual([
      undefined,
      { "x-codex-turn-state": "ts-turn-1" },
      { "x-codex-turn-state": "ts-turn-1" },
      undefined
    ])
  })

  it("propagates turnStateHeader across HTTP fallback retries, clears on 401 refresh, and resets across sessions", async () => {
    const seenHeaders: Array<string | null> = []
    let attempt = 0
    const completedSse = (id: string, turnState?: string) =>
      new Response(
        `event: response.completed\ndata: ${JSON.stringify({
          type: "response.completed",
          response: {
            id,
            status: "completed",
            output: [
              {
                id: `msg-${id}`,
                type: "message",
                role: ROLE.assistant,
                content: [{ type: "output_text", text: "ok" }],
                status: "completed"
              }
            ],
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
              output_tokens: 2
            }
          }
        })}\n\n`,
        {
          status: 200,
          headers: {
            "content-type": "text/event-stream",
            ...(turnState === undefined ? {} : { "x-codex-turn-state": turnState })
          }
        }
      )

    const mockFetch: typeof globalThis.fetch = async (input, init) => {
      attempt += 1
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined)
      )
      seenHeaders.push(headers.get("x-codex-turn-state"))
      if (attempt === 1) {
        return new Response("", {
          status: 200,
          headers: { "content-type": "text/event-stream", "x-codex-turn-state": "ts-http-1" }
        })
      }
      if (attempt === 2) return completedSse("r2", "ts-ignored")
      if (attempt === 3) return completedSse("r3")
      if (attempt === 4) {
        return new Response(JSON.stringify({ error: { message: "expired" } }), {
          status: 401,
          headers: { "content-type": "application/json" }
        })
      }
      if (attempt === 5) return completedSse("r5", "ts-http-2")
      return completedSse(`r${attempt}`)
    }

    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: mockFetch,
      transport: () => "sse",
      connectWebSocket: async () => {
        throw new Error("unused")
      },
      cacheScopeHeader: "session-id",
      turnStateHeader: "x-codex-turn-state"
    })

    const session1 = await provider.openSession?.()
    if (session1 === undefined) throw new Error("Expected openSession")
    try {
      await collect(session1.stream({ ...baseRequest, cacheScope: "sess-1" }))
      await collect(session1.stream({ ...baseRequest, cacheScope: "sess-1" }))
      await collect(session1.stream({ ...baseRequest, cacheScope: "sess-1" }))
      await collect(session1.stream({ ...baseRequest, cacheScope: "sess-1" }))
    } finally {
      await session1.close()
    }

    const session2 = await provider.openSession?.()
    if (session2 === undefined) throw new Error("Expected second openSession")
    try {
      await collect(session2.stream({ ...baseRequest, cacheScope: "sess-1" }))
    } finally {
      await session2.close()
    }

    expect(seenHeaders).toEqual([
      null,
      "ts-http-1",
      "ts-http-1",
      "ts-http-1",
      null,
      "ts-http-2",
      null
    ])
  })

  it("places ROLE.system before async-tool guidance and developer messages in input_developer mode", async () => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({ type: "response.completed", response: simpleCompleted })
          control.end()
        })
    ])
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      fetch: transport.fetchImpl,
      instructionsPlacement: "input_developer"
    })
    const agent = makeAgent(
      { model: "gpt-6.2-sol" },
      {
        provider,
        toolset: {
          entries: () => [
            {
              description: "Slow background tool",
              parameters: { type: "object", properties: {} },
              meta: { name: "slow_job", background: true }
            }
          ],
          loadedNames: () => new Set(),
          load: () => undefined,
          execute: async () => ({ content: "ok", preview: "ok" })
        }
      }
    )
    await collect(
      agent.stream([
        { role: ROLE.system, content: "Static base prompt." },
        { role: ROLE.developer, content: "Hoisted project rules." },
        { role: ROLE.user, content: "Hello" }
      ])
    )
    const body = recordOf(transport.requests[0]?.body)
    const input = recordsOf(body.input)
    expect(body.instructions).toBeUndefined()
    expect(input[0]).toEqual({
      type: "message",
      role: ROLE.developer,
      content: [{ type: "input_text", text: "Static base prompt." }]
    })
    expect(input[1]?.role).toBe(ROLE.developer)
    expect(JSON.stringify(input[1]?.content)).toContain("A tool call still running")
    expect(input[2]).toEqual({
      type: "message",
      role: ROLE.developer,
      content: [{ type: "input_text", text: "Hoisted project rules." }]
    })
  })

  const completedWsEvents = (id: string) => [
    { type: "response.created", response: { id } },
    {
      type: "response.completed",
      response: {
        id,
        status: "completed",
        output: [
          {
            id: `msg-${id}`,
            type: "message",
            role: ROLE.assistant,
            content: [{ type: "output_text", text: "ok" }],
            status: "completed"
          }
        ],
        usage: {
          input_tokens: 10,
          input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
          output_tokens: 2
        }
      }
    }
  ]

  const makeFakeWs = (
    signal: AbortSignal | undefined,
    onSend: (
      event: Readonly<Record<string, unknown>>,
      frameCount: number,
      queue: Array<unknown>,
      close: () => void
    ) => void
  ) => {
    let closed = false
    let wake: (() => void) | undefined
    const queue: Array<unknown> = []
    let frameCount = 0
    const close = () => {
      closed = true
      wake?.()
    }
    signal?.addEventListener("abort", close, { once: true })
    return {
      isClosed: () => closed,
      close,
      send: (event: Readonly<Record<string, unknown>>) => {
        frameCount += 1
        onSend(event, frameCount, queue, close)
        wake?.()
      },
      events: {
        async *[Symbol.asyncIterator]() {
          while (!closed || queue.length > 0) {
            if (queue.length > 0) {
              yield queue.shift()
              continue
            }
            await new Promise<void>((resolve) => {
              wake = resolve
            })
          }
        }
      }
    }
  }

  it("keeps websocketHeaders off HTTP fallback, pools WS across turns with fresh turnState, handles codex.response.metadata and connection limit", async () => {
    const wsConnectHeaders: Array<Readonly<Record<string, string>>> = []
    const httpHeaders: Array<Readonly<Record<string, string>>> = []
    const sentFrames: Array<Readonly<Record<string, unknown>>> = []
    let socketIndex = 0
    let now = 1_000
    let token = "token-1"

    const provider = makeOpenAiResponsesProvider({
      auth: {
        headers: async () => ({ authorization: `Bearer ${token}` })
      },
      fetch: async (input, init) => {
        const headers = new Headers(
          init?.headers ?? (input instanceof Request ? input.headers : undefined)
        )
        httpHeaders.push(Object.fromEntries(headers.entries()))
        return sseResponse((control) => {
          control.send({ type: "response.completed", response: simpleCompleted })
          control.end()
        })
      },
      transport: (model) => (model === "sse-model" ? "sse" : "websocket"),
      websocketHeaders: { "OpenAI-Beta": "responses_websockets=2026-02-06" },
      requestHeaders: (req) => ({
        "x-codex-routing-hint": `model=${req.model}`
      }),
      cacheScopeHeader: "session-id",
      turnStateHeader: "x-codex-turn-state",
      websocketPool: { maxAgeMs: 60_000, idleTimeoutMs: 30_000, now: () => now },
      connectWebSocket: async ({ headers, signal }) => {
        wsConnectHeaders.push(headers)
        const current = ++socketIndex
        return makeFakeWs(signal, (event, frameCount, queue, closeSocket) => {
          sentFrames.push(event)
          if (current === 1 && frameCount === 1) {
            queue.push(
              { type: "codex.response.metadata", headers: { "x-models-etag": "etag-1" } },
              { type: "response.metadata", headers: { "x-codex-turn-state": "ts-turn-1" } }
            )
          }
          if (current === 1 && frameCount === 3) {
            queue.push({
              type: "error",
              error: {
                code: "websocket_connection_limit_reached",
                message: "Responses websocket connection limit reached (60 minutes)."
              }
            })
            closeSocket()
            return
          }
          queue.push(...completedWsEvents(`resp-${current}-${frameCount}`))
        })
      }
    })

    let turn1Reply: ReturnType<typeof completionOf>["message"]
    const turn1 = await provider.openSession?.()
    if (turn1 === undefined) throw new Error("Expected openSession")
    try {
      turn1Reply = completionOf(
        await collect(turn1.stream({ ...baseRequest, cacheScope: "sess-pool" }))
      ).message
    } finally {
      await turn1.close()
    }

    const turn2 = await provider.openSession?.()
    if (turn2 === undefined) throw new Error("Expected openSession")
    try {
      await collect(
        turn2.stream({
          ...baseRequest,
          cacheScope: "sess-pool",
          messages: [...baseRequest.messages, turn1Reply, { role: ROLE.user, content: "Follow up" }]
        })
      )
      await collect(turn2.stream({ ...baseRequest, cacheScope: "sess-pool" }))
    } finally {
      await turn2.close()
    }

    token = "token-2"
    const turn3 = await provider.openSession?.()
    if (turn3 === undefined) throw new Error("Expected openSession")
    try {
      await collect(turn3.stream({ ...baseRequest, cacheScope: "sess-pool" }))
      await collect(turn3.stream({ ...baseRequest, model: "sse-model", cacheScope: "sess-pool" }))
    } finally {
      await turn3.close()
    }

    now += 120_000
    const turn4 = await provider.openSession?.()
    if (turn4 === undefined) throw new Error("Expected openSession")
    try {
      await collect(turn4.stream({ ...baseRequest, cacheScope: "sess-pool" }))
    } finally {
      await turn4.close()
    }

    expect(wsConnectHeaders).toHaveLength(4)
    expect(wsConnectHeaders[0]?.["OpenAI-Beta"]).toBe("responses_websockets=2026-02-06")
    expect(wsConnectHeaders[0]?.["x-codex-routing-hint"]).toBe("model=gpt-5.4")
    expect(sentFrames[1]?.client_metadata).toBeUndefined()
    expect(sentFrames[1]?.previous_response_id).toBe("resp-1-1")
    expect(sentFrames[3]?.previous_response_id).toBeUndefined()
    expect(httpHeaders).toHaveLength(1)
    expect(httpHeaders[0]?.["openai-beta"]).toBeUndefined()
    expect(httpHeaders[0]?.["x-codex-routing-hint"]).toBe("model=sse-model")
  })

  it("captures x-codex-turn-state from codex.response.metadata without pooling turn-state-bound reconnects", async () => {
    const connectHeaders: Array<Readonly<Record<string, string>>> = []
    const sentFrames: Array<Readonly<Record<string, unknown>>> = []
    let socketIndex = 0
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      transport: () => "websocket",
      cacheScopeHeader: "session-id",
      turnStateHeader: "x-codex-turn-state",
      websocketPool: true,
      connectWebSocket: async ({ headers, signal }) => {
        connectHeaders.push(headers)
        const current = ++socketIndex
        return makeFakeWs(signal, (payload, frameCount, queue, closeSocket) => {
          sentFrames.push(recordOf(payload))
          if (current === 1 && frameCount === 1) {
            queue.push({
              type: "codex.response.metadata",
              headers: { "x-codex-turn-state": "ts-turn-1" }
            })
          }
          queue.push(...completedWsEvents(`resp-${current}-${frameCount}`))
          if (current === 1 && frameCount === 1) closeSocket()
        })
      }
    })

    const turn1 = await provider.openSession?.()
    if (turn1 === undefined) throw new Error("Expected openSession")
    try {
      await collect(turn1.stream({ ...baseRequest, cacheScope: "sess-sticky" }))
      await collect(turn1.stream({ ...baseRequest, cacheScope: "sess-sticky" }))
    } finally {
      await turn1.close()
    }

    const turn2 = await provider.openSession?.()
    if (turn2 === undefined) throw new Error("Expected openSession")
    try {
      await collect(turn2.stream({ ...baseRequest, cacheScope: "sess-sticky" }))
    } finally {
      await turn2.close()
    }

    expect(connectHeaders.map((h) => h["x-codex-turn-state"])).toEqual([
      undefined,
      "ts-turn-1",
      undefined
    ])
    expect(sentFrames[1]?.client_metadata).toEqual({ "x-codex-turn-state": "ts-turn-1" })
    expect(sentFrames[2]?.client_metadata).toBeUndefined()
  })
})
