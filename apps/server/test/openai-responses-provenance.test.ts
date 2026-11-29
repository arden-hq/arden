import { ROLE } from "@arden-hq/std/message-vocabulary"
import type { CompletionResponse, ModelProviderRequest, ModelStreamItem } from "@arden-hq/loop"
import { afterEach, describe, expect, it, vi } from "vitest"
import { makeOpenAiCodexRuntime } from "../src/providers/openai-codex/runtime.js"
import { makeOpenAiResponsesProvider } from "../src/providers/openai-responses/index.js"

const encoder = new TextEncoder()

const sseResponse = (events: ReadonlyArray<unknown>): Response => {
  const payload = events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
  return new Response(encoder.encode(payload), {
    status: 200,
    headers: { "content-type": "text/event-stream" }
  })
}

const collect = async (
  iterable: Iterable<ModelStreamItem> | AsyncIterable<ModelStreamItem>
): Promise<Array<ModelStreamItem>> => {
  const items: Array<ModelStreamItem> = []
  for await (const item of iterable) items.push(item)
  return items
}

const baseRequest: ModelProviderRequest = {
  model: "gpt-5.4",
  messages: [{ role: ROLE.user, content: "Hi." }],
  renderInteraction: (interaction) => interaction.content,
  tools: [],
  deferredTools: [],
  toolChoice: "auto"
}

const staticCredentials = { get: async () => ({ accessToken: "token-1" }) }

const isObject = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const inputItems = (body: unknown): ReadonlyArray<Readonly<Record<string, unknown>>> => {
  if (!isObject(body) || !Array.isArray(body.input)) return []
  return body.input.filter(isObject)
}

describe("Server OpenAI Responses provider provenance", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("forwards providerId so Codex origins stay distinct from direct OpenAI API origins", async () => {
    const bodies: Array<unknown> = []
    const fetchImpl: typeof globalThis.fetch = async (_input, init) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")))
      return sseResponse([
        {
          type: "response.completed",
          response: {
            id: "resp-codex",
            model: "gpt-5.4",
            output: [
              {
                type: "reasoning",
                id: "rs_codex_server",
                encrypted_content: "enc-codex-server",
                summary: [{ type: "summary_text", text: "Think" }],
                status: "completed"
              },
              {
                id: "msg-codex",
                type: "message",
                role: ROLE.assistant,
                content: [{ type: "output_text", text: "Done." }],
                status: "completed"
              }
            ],
            usage: { input_tokens: 3, input_tokens_details: { cached_tokens: 0 }, output_tokens: 2 }
          }
        }
      ])
    }

    const codex = makeOpenAiResponsesProvider({
      baseUrl: "https://chatgpt.com/backend-api/codex",
      providerId: "openai-codex",
      credentials: staticCredentials,
      fetch: fetchImpl
    })
    const openAi = makeOpenAiResponsesProvider({
      baseUrl: "https://api.openai.com/v1",
      credentials: staticCredentials,
      fetch: fetchImpl
    })

    const first = (await collect(await codex.stream(baseRequest))).find(
      (item): item is CompletionResponse => item._tag === "Completed"
    )
    expect(first?.message.origin).toEqual({
      provider: "openai-codex",
      api: "openai-responses",
      model: "gpt-5.4",
      requested_model: "gpt-5.4"
    })

    await collect(
      await openAi.stream({
        ...baseRequest,
        messages: [
          { role: ROLE.user, content: "Hi." },
          {
            role: ROLE.assistant,
            content: first?.message.content ?? "",
            provider_state: first?.message.provider_state,
            origin: first?.message.origin
          },
          { role: ROLE.user, content: "Continue on direct OpenAI API." }
        ]
      })
    )

    const secondInput = inputItems(bodies[1])
    expect(secondInput.filter((item) => item.type === "reasoning")).toEqual([])
    expect(secondInput.filter((item) => item.type === "message")).toHaveLength(1)
  })

  it("stamps openai-codex origin on responses produced by makeOpenAiCodexRuntime", async () => {
    vi.stubGlobal("fetch", async (): Promise<Response> =>
      sseResponse([
        {
          type: "response.completed",
          response: {
            id: "resp-runtime-codex",
            model: "gpt-5.4",
            output: [
              {
                id: "msg-runtime",
                type: "message",
                role: ROLE.assistant,
                content: [{ type: "output_text", text: "From Codex runtime." }],
                status: "completed"
              }
            ],
            usage: { input_tokens: 3, input_tokens_details: { cached_tokens: 0 }, output_tokens: 2 }
          }
        }
      ])
    )

    const runtime = await makeOpenAiCodexRuntime({
      credentials: staticCredentials,
      initialCredential: { accessToken: "token-1" },
      baseUrl: "https://chatgpt.com/backend-api/codex",
      resolveClientVersion: async () => "0.1.0",
      httpGet: async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                slug: "gpt-5.4",
                display_name: "GPT-5.4",
                visibility: "list",
                context_window: 128_000,
                default_reasoning_level: "medium",
                supported_reasoning_levels: [{ effort: "medium" }],
                priority: 1
              }
            ]
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        )
    })
    if (runtime === null) throw new Error("expected Codex runtime")

    const completed = (
      await collect(
        await runtime.provider.stream({
          ...baseRequest,
          model: "openai-codex/gpt-5.4"
        })
      )
    ).find((item): item is CompletionResponse => item._tag === "Completed")

    expect(completed?.message.origin).toEqual({
      provider: "openai-codex",
      api: "openai-responses",
      model: "gpt-5.4",
      requested_model: "openai-codex/gpt-5.4"
    })
  })
})
