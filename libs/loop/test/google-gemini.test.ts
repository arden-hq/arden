import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest } from "../src/contracts/index.js"
import { ToolChoice } from "../src/contracts/index.js"
import { API, makeGoogleGeminiProvider } from "../src/providers/google-gemini/provider.js"
import { collect, completionOf, recordOf, recordsOf, scriptedFetch, sseResponse } from "./kit.js"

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

  it("reports toolSearch none, skips thinkingBudget 0 in level mode, and adds skip_thought_signature_validator on cross-route tool calls", async () => {
    const okSse = () =>
      sseResponse([
        {
          modelVersion: "gemini-3.1-pro-preview",
          candidates: [
            { content: { role: "model", parts: [{ text: "18C." }] }, finishReason: "STOP" }
          ],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 3 }
        }
      ])
    const transport = scriptedFetch([okSse, okSse])
    const provider = makeGoogleGeminiProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      thinkingMode: "level",
      fetch: transport.fetch,
      maxAttempts: 1
    })

    expect(await provider.capabilities?.("gemini-3.1-pro-preview")).toMatchObject({
      toolSearch: "none"
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-3.1-pro-preview",
          reasoningEffort: "none",
          messages: [
            { role: ROLE.user, content: "Weather in Paris?" },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: [
                {
                  id: "call_ext_1",
                  type: "function",
                  function: { name: "weather", arguments: '{"city":"Paris"}' }
                }
              ],
              origin: {
                provider: "openai",
                api: "openai-responses",
                model: "gpt-5.4",
                requested_model: "gpt-5.4"
              }
            },
            { role: ROLE.tool, tool_call_id: "call_ext_1", content: "18C" }
          ]
        })
      )
    )

    const firstBody = recordOf(transport.requests[0]?.body)
    expect(firstBody.generationConfig).toBeUndefined()
    const firstContents = recordsOf(firstBody.contents)
    expect(firstContents[1]).toEqual({
      role: "model",
      parts: [
        {
          functionCall: { id: "call_ext_1", name: "weather", args: { city: "Paris" } },
          thoughtSignature: "skip_thought_signature_validator"
        }
      ]
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-4-hydrogen",
          reasoningEffort: "xhigh",
          messages: [
            { role: ROLE.user, content: "Find tools" },
            {
              role: ROLE.assistant,
              content: "Done.",
              tool_calls: null,
              provider_tool_calls: [
                {
                  id: "old_search",
                  name: "tool_search",
                  arguments: { query: "weather" },
                  result: "Loaded weather",
                  loaded_tool_names: ["weather"]
                }
              ]
            },
            { role: ROLE.user, content: "Next" }
          ]
        })
      )
    )
    const secondBody = recordOf(transport.requests[1]?.body)
    expect(secondBody.generationConfig).toEqual({
      thinkingConfig: { includeThoughts: true, thinkingLevel: "XHIGH" }
    })
    expect(recordsOf(secondBody.contents)).toEqual([
      { role: "user", parts: [{ text: "Find tools" }] },
      { role: "model", parts: [{ text: "Done." }] },
      { role: "user", parts: [{ text: "Next" }] }
    ])
  })
})
