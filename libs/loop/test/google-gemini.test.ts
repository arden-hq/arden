import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest } from "../src/contracts/index.js"
import { ToolChoice } from "../src/contracts/index.js"
import { API, makeGoogleGeminiProvider } from "../src/providers/google-gemini/provider.js"
import { collect, completionOf, recordOf, scriptedFetch, sseResponse } from "./kit.js"

const baseRequest = (overrides: Partial<ModelProviderRequest> = {}): ModelProviderRequest => ({
  messages: [
    { role: ROLE.system, content: "Be concise." },
    { role: ROLE.user, content: "Weather in Paris?" }
  ],
  renderInteraction: () => "",
  model: "gemini-2.5-pro",
  tools: [
    {
      name: "weather",
      description: "Get weather",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }
    }
  ],
  deferredTools: [],
  toolChoice: ToolChoice.AUTO,
  ...overrides
})

describe("Google Gemini provider", () => {
  it("streams thought deltas, thoughtSignature, functionCall, and replays signed parts on same route", async () => {
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            modelVersion: "gemini-2.5-pro-001",
            candidates: [
              {
                content: {
                  role: "model",
                  parts: [
                    { text: "Checking Paris.", thought: true, thoughtSignature: "tsig_1" },
                    {
                      functionCall: { id: "gcall_1", name: "weather", args: { city: "Paris" } },
                      thoughtSignature: "tsig_2"
                    }
                  ]
                },
                finishReason: "STOP"
              }
            ],
            usageMetadata: {
              promptTokenCount: 120,
              candidatesTokenCount: 15,
              thoughtsTokenCount: 25,
              cachedContentTokenCount: 40
            }
          }
        ]),
      () =>
        sseResponse([
          {
            modelVersion: "gemini-2.5-pro-001",
            candidates: [
              {
                content: { role: "model", parts: [{ text: "18C." }] },
                finishReason: "STOP"
              }
            ],
            usageMetadata: { promptTokenCount: 160, candidatesTokenCount: 4 }
          }
        ])
    ])

    const provider = makeGoogleGeminiProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const firstItems = await collect(provider.stream(baseRequest({ reasoningEffort: "medium" })))
    const first = completionOf(firstItems)

    expect(transport.requests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse"
    )
    expect(transport.requests[0]?.headers["x-goog-api-key"]).toBe("AIza-test")
    expect(first.finish_reason).toBe("tool_calls")
    expect(first.usage).toEqual({
      prompt_tokens: 120,
      completion_tokens: 40,
      cache_read_tokens: 40,
      cache_write_tokens: 0,
      cost: undefined
    })
    expect(first.message.reasoning_content).toBe("Checking Paris.")
    expect(first.message.provider_state).toEqual({
      [API]: {
        parts: [
          { text: "Checking Paris.", thought: true, thoughtSignature: "tsig_1" },
          {
            functionCall: { id: "gcall_1", name: "weather", args: { city: "Paris" } },
            thoughtSignature: "tsig_2"
          }
        ]
      }
    })

    await collect(
      provider.stream(
        baseRequest({
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Weather in Paris?" },
            first.message,
            { role: ROLE.tool, tool_call_id: "gcall_1", content: "18C" }
          ]
        })
      )
    )

    const secondBody = recordOf(transport.requests[1]?.body)
    const contents = secondBody.contents as ReadonlyArray<Readonly<Record<string, unknown>>>
    expect(contents[1]).toEqual({
      role: "model",
      parts: [
        { text: "Checking Paris.", thought: true, thoughtSignature: "tsig_1" },
        {
          functionCall: { id: "gcall_1", name: "weather", args: { city: "Paris" } },
          thoughtSignature: "tsig_2"
        }
      ]
    })
    expect(contents[2]).toEqual({
      role: "user",
      parts: [
        {
          functionResponse: {
            id: "gcall_1",
            name: "weather",
            response: { output: "18C" }
          }
        }
      ]
    })
  })
})
