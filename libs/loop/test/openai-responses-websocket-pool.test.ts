import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type {
  ChatMessage,
  ModelProvider,
  ModelProviderSession,
  ProviderMessage
} from "../src/contracts/index.js"
import { makeOpenAiResponsesProvider } from "../src/providers/openai-responses/provider.js"
import { collect, completionOf, recordOf } from "./kit.js"
import { baseRequest, simpleCompleted, sseResponse, staticAuth } from "./openai-responses-kit.js"

const asChatMessage = (message: ProviderMessage): ChatMessage => ({
  role: ROLE.assistant,
  content: message.content,
  ...(message.tool_calls === null ? {} : { tool_calls: message.tool_calls }),
  ...(message.provider_state === undefined ? {} : { provider_state: message.provider_state }),
  ...(message.origin === undefined ? {} : { origin: message.origin })
})

const withSession = async <T>(
  provider: ModelProvider,
  run: (session: ModelProviderSession) => Promise<T>
): Promise<T> => {
  const session = await provider.openSession?.()
  if (session === undefined) throw new Error("Expected openSession")
  try {
    return await run(session)
  } finally {
    await session.close()
  }
}

const webSearchTool = {
  name: "web_search",
  description: "Search the web",
  parameters: { type: "object", properties: {} },
  hosted: true
} as const

const completedWsEvents = (id: string, text = "ok") => [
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
          content: [{ type: "output_text", text }],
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

describe("OpenAI Responses WebSocket pooling", () => {
  it("keeps websocketHeaders off HTTP fallback, pools WS across turns with fresh turnState, handles codex.response.metadata and connection limit", async () => {
    const wsConnectHeaders: Array<Readonly<Record<string, string>>> = []
    const httpHeaders: Array<Readonly<Record<string, string>>> = []
    const sentFrames: Array<Readonly<Record<string, unknown>>> = []
    let socketIndex = 0
    let now = 1_000
    let token = "token-1"

    const provider = makeOpenAiResponsesProvider({
      auth: { headers: async () => ({ authorization: `Bearer ${token}` }) },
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
      requestHeaders: (req) => ({ "x-codex-routing-hint": `model=${req.model}` }),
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

    const turn1Reply = await withSession(provider, async (s) =>
      asChatMessage(
        completionOf(await collect(s.stream({ ...baseRequest, cacheScope: "sess-pool" }))).message
      )
    )

    await withSession(provider, async (s) => {
      await collect(
        s.stream({
          ...baseRequest,
          cacheScope: "sess-pool",
          messages: [...baseRequest.messages, turn1Reply, { role: ROLE.user, content: "Follow up" }]
        })
      )
      await collect(s.stream({ ...baseRequest, cacheScope: "sess-pool" }))
    })

    token = "token-2"
    await withSession(provider, async (s) => {
      await collect(s.stream({ ...baseRequest, cacheScope: "sess-pool" }))
      await collect(s.stream({ ...baseRequest, model: "sse-model", cacheScope: "sess-pool" }))
    })

    now += 120_000
    await withSession(provider, (s) =>
      collect(s.stream({ ...baseRequest, cacheScope: "sess-pool" }))
    )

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

  it("captures x-codex-turn-state without pooling turn-state-bound reconnects or borrowing a pooled socket mid-turn", async () => {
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

    await withSession(provider, async (turn1) => {
      await collect(turn1.stream({ ...baseRequest, cacheScope: "sess-sticky" }))
      await withSession(provider, (sibling) =>
        collect(sibling.stream({ ...baseRequest, cacheScope: "sess-sticky" }))
      )
      await collect(turn1.stream({ ...baseRequest, cacheScope: "sess-sticky" }))
    })
    await withSession(provider, (turn2) =>
      collect(turn2.stream({ ...baseRequest, cacheScope: "sess-sticky" }))
    )

    expect(connectHeaders.map((h) => h["x-codex-turn-state"])).toEqual([
      undefined,
      undefined,
      "ts-turn-1"
    ])
    expect(sentFrames[2]?.client_metadata).toEqual({ "x-codex-turn-state": "ts-turn-1" })
    expect(sentFrames[3]?.client_metadata).toBeUndefined()
  })

  it("partitions pooled and in-session WebSockets by web_search so a fork never poisons a web_search session", async () => {
    const socketFrames = new Map<number, Array<Readonly<Record<string, unknown>>>>()
    let socketIndex = 0
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      transport: () => "websocket",
      cacheScopeHeader: "session-id",
      websocketPool: true,
      connectWebSocket: async ({ signal }) => {
        const current = ++socketIndex
        const frames: Array<Readonly<Record<string, unknown>>> = []
        socketFrames.set(current, frames)
        let firstHadWebSearch: boolean | undefined
        return makeFakeWs(signal, (payload, frameCount, queue) => {
          const frame = recordOf(payload)
          frames.push(frame)
          const hasWebSearch = Array.isArray(frame.tools)
            ? frame.tools.some((tool) => recordOf(tool).type === "web_search")
            : false
          firstHadWebSearch ??= hasWebSearch
          if (!firstHadWebSearch && hasWebSearch) {
            queue.push({
              type: "error",
              error: {
                type: "invalid_request_error",
                code: "unsupported_parameter",
                message: "The 'web_search' tool is not available for this request."
              }
            })
            return
          }
          queue.push(...completedWsEvents(`resp-${current}-${frameCount}`))
        })
      }
    })

    await withSession(provider, (fork) =>
      collect(fork.stream({ ...baseRequest, cacheScope: "sess-shared", tools: [] }))
    )
    const parentReply1 = await withSession(provider, async (parent) =>
      asChatMessage(
        completionOf(
          await collect(
            parent.stream({ ...baseRequest, cacheScope: "sess-shared", tools: [webSearchTool] })
          )
        ).message
      )
    )
    await withSession(provider, async (mixed) => {
      await collect(mixed.stream({ ...baseRequest, cacheScope: "sess-shared", tools: [] }))
      await collect(
        mixed.stream({
          ...baseRequest,
          cacheScope: "sess-shared",
          tools: [webSearchTool],
          messages: [
            ...baseRequest.messages,
            parentReply1,
            { role: ROLE.user, content: "Follow up" }
          ]
        })
      )
    })

    expect(socketIndex).toBe(2)
    expect(socketFrames.get(2)?.[1]?.previous_response_id).toBe("resp-2-1")
  })

  it("closes a socket on mid-stream exit so unread frames are never pooled into the next session", async () => {
    let socketIndex = 0
    const provider = makeOpenAiResponsesProvider({
      auth: staticAuth,
      transport: () => "websocket",
      cacheScopeHeader: "session-id",
      websocketPool: true,
      connectWebSocket: async ({ signal }) => {
        const current = ++socketIndex
        return makeFakeWs(signal, (_payload, frameCount, queue) => {
          const text = current === 1 ? "stale answer" : "fresh answer"
          const [created, completed] = completedWsEvents(`resp-${current}-${frameCount}`, text)
          queue.push(created, { type: "response.output_text.delta", delta: text }, completed)
        })
      }
    })

    await withSession(provider, async (turn1) => {
      for await (const item of await turn1.stream({ ...baseRequest, cacheScope: "sess-early" })) {
        if (item._tag === "TextDelta") break
      }
    })
    const reply = await withSession(
      provider,
      async (turn2) =>
        completionOf(await collect(turn2.stream({ ...baseRequest, cacheScope: "sess-early" })))
          .message.content
    )

    expect(socketIndex).toBe(2)
    expect(reply).toBe("fresh answer")
  })
})
