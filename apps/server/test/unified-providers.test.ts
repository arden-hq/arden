import { describe, expect, it, vi } from "vitest"
import { Effect } from "effect"
import {
  chatGroups,
  checkChatEndpoint,
  providerCapabilities,
  serverModels
} from "../src/models/endpoints/chat.js"
import {
  makeOpenAiApiTranscription,
  OPENAI_API_BASE_URL
} from "../src/providers/openai-api/route.js"
import { ANTHROPIC_BASE_URL, anthropicProvider } from "../src/providers/anthropic/route.js"
import { GEMINI_BASE_URL, geminiProvider } from "../src/providers/gemini/route.js"
import { parseSettings } from "../src/serve/settings.js"
import { modelsFor } from "../src/serve/models.js"

const sse = (frames: ReadonlyArray<unknown>): Response => {
  const encoder = new TextEncoder()
  const body = frames
    .map((frame) => `data: ${typeof frame === "string" ? frame : JSON.stringify(frame)}\n\n`)
    .join("")
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(body))
        controller.close()
      }
    }),
    { status: 200, headers: { "content-type": "text/event-stream" } }
  )
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  })

describe("unified providers", () => {
  it("declares exact capabilities per service", () => {
    expect(providerCapabilities("openai")).toEqual(["chat", "dictation", "live_transcription"])
    expect(providerCapabilities("anthropic")).toEqual(["chat"])
    expect(providerCapabilities("gemini")).toEqual(["chat"])
    expect(providerCapabilities("openrouter")).toEqual(["chat"])
    expect(providerCapabilities("llama.cpp")).toEqual(["chat"])
    expect(providerCapabilities("custom")).toEqual(["chat"])
  })

  it("auto-discovers and verifies OpenAI API via Responses wire", async () => {
    const fetch: typeof globalThis.fetch = async (input) => {
      const url = String(input)
      if (url === `${OPENAI_API_BASE_URL}/models`) {
        return jsonResponse({ data: [{ id: "gpt-5.4" }, { id: "gpt-5.4-mini" }] })
      }
      if (url === `${OPENAI_API_BASE_URL}/responses`) {
        return sse([
          {
            type: "response.completed",
            response: {
              id: "resp_1",
              model: "gpt-5.4",
              status: "completed",
              output: [
                {
                  type: "message",
                  id: "msg_1",
                  role: "assistant",
                  status: "completed",
                  content: [{ type: "output_text", text: "OK" }]
                }
              ],
              usage: { input_tokens: 4, output_tokens: 1, total_tokens: 5 }
            }
          }
        ])
      }
      return new Response(null, { status: 404 })
    }

    const result = await checkChatEndpoint({
      service: "openai",
      baseUrl: OPENAI_API_BASE_URL,
      models: [],
      key: "sk-test",
      fetch
    })

    expect(result.result).toBe("works")
    if (result.result === "works") {
      expect(result.models.map((m) => m.id)).toEqual(["gpt-5.4", "gpt-5.4-mini"])
    }
  })

  it("auto-discovers and verifies Anthropic via Messages wire", async () => {
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (headers.get("x-api-key") !== "sk-ant-test")
        return jsonResponse({ error: { type: "authentication_error" } }, 401)
      if (url === `${ANTHROPIC_BASE_URL}/models?limit=100`) {
        return jsonResponse({
          data: [
            {
              id: "claude-sonnet-4-6",
              created_at: "2026-02-17T00:00:00Z",
              max_input_tokens: 1_000_000,
              max_tokens: 128_000
            },
            {
              id: "claude-opus-5-5",
              created_at: "2026-09-21T16:24:00Z",
              max_input_tokens: 1_000_000,
              max_tokens: 128_000
            }
          ]
        })
      }
      if (url === `${ANTHROPIC_BASE_URL}/messages`) {
        return sse([
          {
            type: "message_start",
            message: { model: "claude-opus-5-5", usage: { input_tokens: 5 } }
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "OK" } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 1 }
          },
          { type: "message_stop" }
        ])
      }
      return new Response(null, { status: 404 })
    }

    const result = await checkChatEndpoint({
      service: "anthropic",
      baseUrl: ANTHROPIC_BASE_URL,
      models: [],
      key: "sk-ant-test",
      fetch
    })

    expect(result.result).toBe("works")
    if (result.result === "works") {
      expect(
        result.models.map((m) => ({ id: m.id, reasoningEfforts: m.reasoningEfforts }))
      ).toEqual([
        { id: "claude-opus-5-5", reasoningEfforts: ["low", "medium", "high", "max"] },
        { id: "claude-sonnet-4-6", reasoningEfforts: ["none", "low", "medium", "high", "max"] }
      ])
    }

    const loaded = serverModels({
      stored: {
        id: "anthropic-saved",
        name: "Anthropic",
        service: "anthropic",
        baseUrl: ANTHROPIC_BASE_URL,
        hasKey: true,
        models: [
          {
            id: "claude-opus-5-5",
            window: 200_000,
            outputCap: 16_384,
            reasoningEfforts: ["none", "low", "medium", "high", "max"],
            compat: { imageInput: true, structuredOutput: "json_schema" }
          }
        ]
      },
      group: { id: "anthropic-saved", label: "Anthropic" },
      key: "sk-ant-test",
      fetch,
      report: () => undefined
    })
    expect(loaded.models[0]?.reasoningEfforts).toEqual(["low", "medium", "high", "max"])
  })

  it("logs a structured warning when Anthropic reports thinking_dropped input_transformations", async () => {
    const drops = [{ path: "messages[1].content[0]", reason: "invalid_signature" }]
    const fetch: typeof globalThis.fetch = async (input) => {
      if (String(input) === `${ANTHROPIC_BASE_URL}/messages`) {
        return sse([
          {
            type: "message_start",
            message: {
              model: "claude-sonnet-4-6",
              usage: { input_tokens: 12 },
              input_transformations: [
                {
                  type: "thinking_dropped",
                  path: "messages[1].content[0]",
                  reason: "invalid_signature"
                }
              ]
            }
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "OK" } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 1 }
          },
          { type: "message_stop" }
        ])
      }
      return new Response(null, { status: 404 })
    }
    const provider = anthropicProvider({
      baseUrl: ANTHROPIC_BASE_URL,
      key: "sk-ant-test",
      fetch,
      providerId: "anthropic",
      models: [
        {
          id: "claude-sonnet-4-6",
          contextLimit: 200_000,
          outputCap: 16_384,
          reasoningEfforts: ["none", "low", "medium", "high", "max"],
          compat: { imageInput: true, structuredOutput: "json_schema" }
        }
      ]
    })
    const logged: Array<ReadonlyArray<unknown>> = []
    const logSpy = vi
      .spyOn(console, "log")
      .mockImplementation((...args: ReadonlyArray<unknown>) => {
        logged.push(args)
      })
    const warnSpy = vi
      .spyOn(console, "warn")
      .mockImplementation((...args: ReadonlyArray<unknown>) => {
        logged.push(args)
      })
    try {
      for await (const _item of await provider.stream({
        model: "claude-sonnet-4-6",
        messages: [{ role: "user", content: "Hi" }],
        tools: []
      })) {
        void _item
      }
    } finally {
      logSpy.mockRestore()
      warnSpy.mockRestore()
    }
    const warning = logged.find((entry) =>
      entry.some((part) => String(part).includes("Anthropic dropped thinking blocks"))
    )
    expect(warning).toBeDefined()
    expect(warning?.at(-1)).toEqual({
      providerId: "anthropic",
      model: "claude-sonnet-4-6",
      count: 1,
      drops
    })
  })

  it("auto-discovers and verifies Gemini chat", async () => {
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = String(input)
      const headers = new Headers(init?.headers)
      if (headers.get("x-goog-api-key") !== "AIza-test")
        return jsonResponse({ error: { status: "UNAUTHENTICATED" } }, 401)
      if (url === `${GEMINI_BASE_URL}/models?pageSize=100`) {
        return jsonResponse({
          models: [
            {
              name: "models/gemini-2.5-pro",
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 65_536,
              supportedGenerationMethods: ["generateContent"],
              thinking: true
            }
          ],
          nextPageToken: "page-2"
        })
      }
      if (url === `${GEMINI_BASE_URL}/models?pageSize=100&pageToken=page-2`) {
        return jsonResponse({
          models: [
            {
              name: "models/gemini-4-neon",
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 1_048_576,
              supportedGenerationMethods: ["generateContent"],
              thinking: true
            },
            {
              name: "models/gemini-4-argon",
              inputTokenLimit: 1_048_576,
              outputTokenLimit: 32_768,
              supportedGenerationMethods: ["generateContent"],
              thinking: true
            }
          ]
        })
      }
      if (url === `${GEMINI_BASE_URL}/interactions`) {
        return sse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-neon" }
          },
          { event_type: "step.start", index: 0, step: { type: "model_output" } },
          { event_type: "step.delta", index: 0, delta: { type: "text", text: "OK" } },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "completed",
              model: "gemini-4-neon",
              usage: { total_input_tokens: 4, total_output_tokens: 1, total_cached_tokens: 0 }
            }
          }
        ])
      }
      if (url === `${GEMINI_BASE_URL}/models/gemini-2.5-pro:streamGenerateContent?alt=sse`) {
        return sse([
          {
            modelVersion: "gemini-2.5-pro",
            candidates: [
              { content: { role: "model", parts: [{ text: "OK" }] }, finishReason: "STOP" }
            ],
            usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1 }
          }
        ])
      }
      if (url === `${GEMINI_BASE_URL}/models/gemini-embedding-2:batchEmbedContents`) {
        return jsonResponse({ embeddings: [{ values: [0.6, 0.8] }] })
      }
      return new Response(null, { status: 404 })
    }

    const chat = await checkChatEndpoint({
      service: "gemini",
      baseUrl: GEMINI_BASE_URL,
      models: [],
      key: "AIza-test",
      fetch
    })
    expect(chat.result).toBe("works")
    if (chat.result === "works") {
      expect(chat.models.map((m) => m.id)).toEqual([
        "gemini-4-argon",
        "gemini-4-neon",
        "gemini-2.5-pro"
      ])
      expect(chat.models[0]?.window).toBe(1_048_576)
      expect(chat.models[0]?.outputCap).toBe(32_768)
      expect(chat.models[1]?.outputCap).toBe(65_536)
      expect(chat.models[0]?.reasoningEfforts).toEqual(["low", "medium", "high"])
      expect(chat.models[1]?.reasoningEfforts).toEqual(["low", "medium", "high", "xhigh"])
      expect(chat.models[2]?.reasoningEfforts).toEqual(["low", "medium", "high"])
    }

    const routed = geminiProvider({
      baseUrl: GEMINI_BASE_URL,
      key: "AIza-test",
      fetch,
      providerId: "gemini",
      models: [
        {
          id: "gemini-4-neon",
          contextLimit: 1_048_576,
          outputCap: 65_536,
          reasoningEfforts: ["low", "medium", "high", "xhigh"],
          compat: { imageInput: true, structuredOutput: "json_schema" }
        },
        {
          id: "gemini-2.5-pro",
          contextLimit: 1_048_576,
          outputCap: 65_536,
          reasoningEfforts: ["low", "medium", "high"],
          compat: { imageInput: true, structuredOutput: "json_schema" }
        }
      ]
    })
    expect(await routed.capabilities?.("gemini-4-neon")).toMatchObject({ toolSearch: "client" })
    expect(await routed.capabilities?.("gemini-2.5-pro")).toMatchObject({ toolSearch: "none" })
    const legacyChunks: Array<unknown> = []
    for await (const item of await routed.stream({
      model: "gemini-2.5-pro",
      messages: [{ role: "user", content: "Hi" }],
      renderInteraction: () => "",
      tools: [],
      deferredTools: [],
      toolChoice: "auto"
    })) {
      legacyChunks.push(item)
    }
    expect(legacyChunks.length).toBeGreaterThan(0)

    const customUrls: Array<string> = []
    const customRouted = geminiProvider({
      baseUrl: "https://gemini-proxy.example/v1beta",
      key: "AIza-test",
      fetch: async (input) => {
        customUrls.push(String(input))
        return sse([
          {
            modelVersion: "gemini-4-neon",
            candidates: [
              { content: { role: "model", parts: [{ text: "OK" }] }, finishReason: "STOP" }
            ],
            usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 1 }
          }
        ])
      },
      providerId: "gemini-proxy",
      models: [
        {
          id: "gemini-4-neon",
          contextLimit: 1_048_576,
          outputCap: 65_536,
          reasoningEfforts: ["low", "medium", "high", "xhigh"],
          compat: { imageInput: true, structuredOutput: "json_schema" }
        }
      ]
    })
    for await (const _item of await customRouted.stream({
      model: "gemini-4-neon",
      messages: [{ role: "user", content: "Hi" }],
      renderInteraction: () => "",
      tools: [],
      deferredTools: [],
      toolChoice: "auto"
    })) {
      void _item
    }
    expect(customUrls).toEqual([
      "https://gemini-proxy.example/v1beta/models/gemini-4-neon:streamGenerateContent?alt=sse"
    ])
  })

  it("transcribes dictation through OpenAI API", async () => {
    const fetch: typeof globalThis.fetch = async (input, init) => {
      expect(String(input)).toBe(`${OPENAI_API_BASE_URL}/audio/transcriptions`)
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer sk-test")
      return jsonResponse({ text: "Hello world" })
    }
    const source = makeOpenAiApiTranscription({
      baseUrl: OPENAI_API_BASE_URL,
      key: "sk-test",
      fetch
    })
    const text = await source.transcribe(
      { bytes: new Uint8Array([1, 2, 3]), mediaType: "audio/webm" },
      new AbortController().signal
    )
    expect(text).toBe("Hello world")
  })

  it("supports anthropic and gemini provider kinds in headless serve settings", async () => {
    const anthSettings = parseSettings({
      dataDirectory: "/tmp/arden-test",
      provider: { kind: "anthropic", apiKeyEnv: "ANTHROPIC_API_KEY" },
      model: "claude-sonnet-4-6"
    })
    const anthFetch: typeof globalThis.fetch = async () =>
      jsonResponse({ data: [{ id: "claude-sonnet-4-6", max_input_tokens: 200_000 }] })
    const anthRoute = await modelsFor(anthSettings, {
      env: { ANTHROPIC_API_KEY: "sk-ant-test" },
      fetch: anthFetch
    })
    expect(anthRoute.provider).toBeDefined()

    const gemSettings = parseSettings({
      dataDirectory: "/tmp/arden-test",
      provider: { kind: "gemini", apiKeyEnv: "GEMINI_API_KEY" },
      model: "gemini-2.5-pro"
    })
    const gemFetch: typeof globalThis.fetch = async () =>
      jsonResponse({
        models: [
          {
            name: "models/gemini-2.5-pro",
            inputTokenLimit: 1_048_576,
            supportedGenerationMethods: ["generateContent"]
          }
        ]
      })
    const gemRoute = await modelsFor(gemSettings, {
      env: { GEMINI_API_KEY: "AIza-test" },
      fetch: gemFetch
    })
    expect(gemRoute.provider).toBeDefined()
  })

  it("uses the provider display name in errors rather than the internal model-server UUID", async () => {
    const serverId = "bfcf7d2b-0b39-40b9-a925-c9d1792245ae"
    const group = chatGroups([{ id: serverId, service: "gemini", baseUrl: GEMINI_BASE_URL }]).get(
      serverId
    )
    expect(group).toEqual({ id: `model-server-${serverId}`, name: "Gemini" })
    if (group === undefined) return

    let attempts = 0
    const built = serverModels({
      stored: {
        id: serverId,
        service: "gemini",
        baseUrl: GEMINI_BASE_URL,
        models: [
          {
            id: "gemini-4-neon",
            window: 1_048_576,
            outputCap: 65_536,
            reasoningEfforts: ["low", "medium", "high", "xhigh"],
            compat: { imageInput: true, structuredOutput: "json_schema" }
          }
        ]
      },
      group,
      key: "AIza-test",
      fetch: async () => {
        attempts += 1
        return new Response(
          JSON.stringify({
            error: {
              message: "gemini-4-neon is currently experiencing high demand.",
              code: "service_unavailable"
            }
          }),
          {
            status: 503,
            headers: { "content-type": "application/json", "retry-after-ms": "0" }
          }
        )
      },
      report: () => undefined
    })

    const run = async () => {
      for await (const _ of await built.provider.stream({
        messages: [{ role: "user", content: "Hi" }],
        renderInteraction: () => "",
        model: "gemini-4-neon",
        tools: [],
        deferredTools: [],
        toolChoice: "auto",
        signal: AbortSignal.timeout(10_000)
      }))
        void _
    }

    await expect(run()).rejects.toMatchObject({
      code: "provider_unavailable",
      message: expect.stringMatching(/^Gemini request failed with status 503:/)
    })
    expect(attempts).toBe(5)
  })
})
