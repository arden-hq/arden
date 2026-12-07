import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest, ToolDeclaration, ToolSearch } from "../src/contracts/index.js"
import { ToolChoice } from "../src/contracts/index.js"
import {
  API,
  interactionsCapabilities,
  makeGoogleInteractionsProvider,
  normalizeThinkingLevel,
  SKIP_THOUGHT_SIGNATURE_VALIDATOR,
  usesInteractionsApi
} from "../src/providers/google-interactions/provider.js"
import { collect, completionOf, recordOf, recordsOf, scriptedFetch, sseResponse } from "./kit.js"

const baseRequest = (overrides: Partial<ModelProviderRequest> = {}): ModelProviderRequest => ({
  messages: [
    { role: ROLE.system, content: "Be concise." },
    { role: ROLE.user, content: "Weather in Paris?" }
  ],
  renderInteraction: () => "",
  model: "gemini-4-argon",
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

const completedTextSse = (model: string, text = "Ok.") =>
  sseResponse([
    { event_type: "interaction.created", interaction: { object: "interaction", model } },
    { event_type: "step.start", index: 0, step: { type: "model_output" } },
    { event_type: "step.delta", index: 0, delta: { type: "text", text } },
    { event_type: "step.stop", index: 0 },
    {
      event_type: "interaction.completed",
      interaction: {
        status: "completed",
        model,
        usage: {
          total_input_tokens: 10,
          total_cached_tokens: 0,
          total_output_tokens: 2,
          total_thought_tokens: 0
        }
      }
    }
  ])

describe("Google Interactions provider", () => {
  it("models version capabilities and normalizes thinking levels per Gemini generation", async () => {
    expect(usesInteractionsApi("gemini-4-hydrogen")).toBe(true)
    expect(usesInteractionsApi("models/gemini-4-argon")).toBe(true)
    expect(usesInteractionsApi("gemini-3.8-flash")).toBe(true)
    expect(usesInteractionsApi("gemini-3.5-flash")).toBe(true)
    expect(usesInteractionsApi("gemini-3.1-pro-preview")).toBe(false)
    expect(usesInteractionsApi("gemini-2.5-pro")).toBe(false)
    expect(usesInteractionsApi("custom-model")).toBe(false)

    expect(interactionsCapabilities("gemini-4-hydrogen")).toEqual({
      supportsToolSearch: true,
      supportsSystemInput: true,
      thinkingLevels: ["low", "medium", "high", "xhigh"]
    })
    expect(interactionsCapabilities("gemini-4-argon")).toEqual({
      supportsToolSearch: true,
      supportsSystemInput: false,
      thinkingLevels: ["low", "medium", "high"]
    })
    expect(interactionsCapabilities("gemini-4-carbon")).toEqual({
      supportsToolSearch: true,
      supportsSystemInput: true,
      thinkingLevels: ["low", "medium", "high"]
    })
    expect(interactionsCapabilities("gemini-3.8-flash")).toEqual({
      supportsToolSearch: true,
      supportsSystemInput: false,
      thinkingLevels: ["low", "medium", "high"]
    })
    expect(interactionsCapabilities("gemini-3.6-flash")).toEqual({
      supportsToolSearch: true,
      supportsSystemInput: false,
      thinkingLevels: ["minimal", "low", "medium", "high"]
    })
    expect(interactionsCapabilities("gemini-3.5-flash")).toEqual({
      supportsToolSearch: false,
      supportsSystemInput: false,
      thinkingLevels: ["minimal", "low", "medium", "high"]
    })
    expect(interactionsCapabilities("gemini-3.5-flash-lite")).toEqual({
      supportsToolSearch: false,
      supportsSystemInput: false,
      thinkingLevels: ["minimal", "low", "medium", "high"]
    })

    expect(normalizeThinkingLevel("gemini-4-neon", "xhigh")).toBe("xhigh")
    expect(normalizeThinkingLevel("gemini-4-neon", "max")).toBe("xhigh")
    expect(normalizeThinkingLevel("gemini-4-argon", "xhigh")).toBe("high")
    expect(normalizeThinkingLevel("gemini-4-argon", "minimal")).toBe("low")
    expect(normalizeThinkingLevel("gemini-4-argon", "none")).toBeUndefined()
    expect(normalizeThinkingLevel("gemini-3.6-flash", "minimal")).toBe("minimal")
    expect(normalizeThinkingLevel("gemini-3-pro", "medium")).toBe("high")

    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      maxAttempts: 1
    })
    expect(await provider.capabilities?.("gemini-4-argon")).toMatchObject({
      toolSearch: "client"
    })
    expect(await provider.capabilities?.("gemini-3.5-flash-lite")).toMatchObject({
      toolSearch: "none"
    })
  })

  it("streams thought summaries, signatures, text, function calls, cached usage, and replays steps on same route", async () => {
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-hydrogen" }
          },
          { event_type: "interaction.status_update", status: "in_progress" },
          { event_type: "step.start", index: 0, step: { type: "thought" } },
          {
            event_type: "step.delta",
            index: 0,
            delta: {
              type: "thought_summary",
              content: { type: "text", text: "Checking Paris." }
            }
          },
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "thought_signature", signature: "sig_thought_1" }
          },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "step.start",
            index: 1,
            step: { type: "function_call", id: "call_1", name: "weather", arguments: {} }
          },
          {
            event_type: "step.delta",
            index: 1,
            delta: { type: "arguments_delta", arguments: '{"city":"Paris"}' }
          },
          { event_type: "step.stop", index: 1 },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "requires_action",
              model: "gemini-4-hydrogen",
              usage: {
                total_input_tokens: 6106,
                total_cached_tokens: 4036,
                total_output_tokens: 14,
                total_thought_tokens: 40
              },
              steps: [
                { type: "thought", signature: "sig_thought_1" },
                {
                  type: "function_call",
                  id: "call_1",
                  name: "weather",
                  arguments: { city: "Paris" }
                }
              ]
            }
          }
        ]),
      () => completedTextSse("gemini-4-hydrogen", "18C.")
    ])

    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const firstItems = await collect(
      provider.stream(
        baseRequest({
          model: "models/gemini-4-hydrogen",
          reasoningEffort: "xhigh",
          maxOutputTokens: 1_024
        })
      )
    )
    const first = completionOf(firstItems)

    expect(transport.requests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/interactions"
    )
    expect(transport.requests[0]?.headers["x-goog-api-key"]).toBe("AIza-test")
    expect(recordOf(transport.requests[0]?.body)).toMatchObject({
      model: "gemini-4-hydrogen",
      store: false,
      stream: true,
      system_instruction: "Be concise.",
      generation_config: {
        max_output_tokens: 1_024,
        thinking_level: "xhigh",
        thinking_summaries: "auto"
      }
    })
    expect(first.finish_reason).toBe("tool_calls")
    expect(first.message.reasoning_content).toBe("Checking Paris.")
    expect(first.usage).toEqual({
      prompt_tokens: 2070,
      completion_tokens: 54,
      cache_read_tokens: 4036,
      cache_write_tokens: 0,
      cost: undefined
    })
    expect(first.message.provider_state).toEqual({
      [API]: {
        steps: [
          { type: "thought", signature: "sig_thought_1" },
          { type: "function_call", id: "call_1", name: "weather", arguments: { city: "Paris" } }
        ]
      }
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "models/gemini-4-hydrogen",
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Weather in Paris?" },
            first.message,
            { role: ROLE.tool, tool_call_id: "call_1", content: "18C" }
          ]
        })
      )
    )

    const secondInput = recordsOf(recordOf(transport.requests[1]?.body).input)
    expect(secondInput).toEqual([
      { type: "user_input", content: [{ type: "text", text: "Weather in Paris?" }] },
      { type: "thought", signature: "sig_thought_1" },
      { type: "function_call", id: "call_1", name: "weather", arguments: { city: "Paris" } },
      {
        type: "function_result",
        call_id: "call_1",
        name: "weather",
        result: [{ type: "text", text: "18C" }]
      }
    ])
  })

  it("keeps top-level tools static on client tool_search, returns schemas inline in function_result, and respects preloads and removals", async () => {
    const convertTool: ToolDeclaration = {
      name: "convert_currency",
      description: "Convert currency",
      parameters: {
        type: "object",
        properties: { amount: { type: "number" } },
        required: ["amount"]
      }
    }
    const summaryTool: ToolDeclaration = {
      name: "set_chat_summary",
      description: "Save chat summary",
      parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] }
    }
    const byName = new Map<string, ToolDeclaration>([
      [convertTool.name, convertTool],
      [summaryTool.name, summaryTool]
    ])
    const toolSearch: ToolSearch = {
      description: "Search deferred tools",
      catalogListing: "- other: convert_currency, set_chat_summary",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      },
      search: () => ({
        tools: [convertTool],
        matched: ["convert_currency"],
        alreadyLoaded: []
      }),
      lookup: (names) => names.flatMap((name) => byName.get(name) ?? [])
    }

    const transport = scriptedFetch([
      () => completedTextSse("gemini-4-argon"),
      () => completedTextSse("gemini-4-argon"),
      () => completedTextSse("gemini-4-argon")
    ])
    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-4-argon",
          deferredTools: [convertTool, summaryTool],
          toolSearch
        })
      )
    )
    const turn1Tools = recordsOf(recordOf(transport.requests[0]?.body).tools)
    expect(turn1Tools).toEqual([
      {
        type: "function",
        name: "weather",
        description: "Get weather",
        parameters: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"]
        }
      },
      {
        type: "tool_search",
        execution: "client",
        name: "tool_search",
        description: "Search deferred tools",
        parameters: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"]
        }
      }
    ])

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-4-argon",
          deferredTools: [convertTool, summaryTool],
          toolSearch,
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Convert 100 USD" },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: null,
              provider_tool_calls: [
                {
                  id: "call_search_1",
                  name: "tool_search",
                  arguments: { query: "currency" },
                  result: "Loaded convert_currency",
                  loaded_tool_names: ["convert_currency"]
                }
              ],
              provider_state: {
                [API]: {
                  steps: [
                    { type: "thought", signature: "sig_s1" },
                    {
                      type: "function_call",
                      id: "call_search_1",
                      name: "tool_search",
                      arguments: { query: "currency" }
                    }
                  ]
                }
              },
              origin: {
                provider: "gemini",
                api: API,
                model: "gemini-4-argon",
                requested_model: "gemini-4-argon"
              }
            }
          ]
        })
      )
    )

    const turn2Body = recordOf(transport.requests[1]?.body)
    expect(recordsOf(turn2Body.tools)).toEqual(turn1Tools)
    expect(recordsOf(turn2Body.input)[3]).toEqual({
      type: "function_result",
      call_id: "call_search_1",
      name: "tool_search",
      result: [
        { type: "text", text: "Loaded convert_currency" },
        {
          type: "function",
          name: "convert_currency",
          description: "Convert currency",
          parameters: {
            type: "object",
            properties: { amount: { type: "number" } },
            required: ["amount"]
          }
        }
      ]
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-4-argon",
          deferredTools: [convertTool, summaryTool],
          toolSearch,
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Summarize" },
            {
              role: ROLE.developer,
              content: "",
              loaded_tools: ["set_chat_summary", "convert_currency"]
            },
            { role: ROLE.developer, content: "", removed_tools: ["convert_currency"] },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: null,
              provider_tool_calls: [
                {
                  id: "call_search_2",
                  name: "tool_search",
                  arguments: { query: "currency" },
                  result: "Loaded convert_currency",
                  loaded_tool_names: ["convert_currency"]
                }
              ]
            }
          ]
        })
      )
    )

    const turn3Body = recordOf(transport.requests[2]?.body)
    expect(recordsOf(turn3Body.tools)).toEqual(turn1Tools)
    const turn3Input = recordsOf(turn3Body.input)
    expect(turn3Input).toEqual([
      { type: "user_input", content: [{ type: "text", text: "Summarize" }] },
      { type: "thought", signature: SKIP_THOUGHT_SIGNATURE_VALIDATOR },
      {
        type: "function_call",
        id: "tool-load-1-set_chat_summary,convert_currency",
        name: "tool_search",
        arguments: { query: "select:set_chat_summary,convert_currency" }
      },
      {
        type: "function_result",
        call_id: "tool-load-1-set_chat_summary,convert_currency",
        name: "tool_search",
        result: [
          {
            type: "function",
            name: "set_chat_summary",
            description: "Save chat summary",
            parameters: {
              type: "object",
              properties: { title: { type: "string" } },
              required: ["title"]
            }
          },
          {
            type: "function",
            name: "convert_currency",
            description: "Convert currency",
            parameters: {
              type: "object",
              properties: { amount: { type: "number" } },
              required: ["amount"]
            }
          }
        ]
      },
      { type: "thought", signature: SKIP_THOUGHT_SIGNATURE_VALIDATOR },
      {
        type: "function_call",
        id: "call_search_2",
        name: "tool_search",
        arguments: { query: "currency" }
      },
      {
        type: "function_result",
        call_id: "call_search_2",
        name: "tool_search",
        result: [
          { type: "text", text: "Loaded convert_currency" },
          {
            type: "function",
            name: "convert_currency",
            description: "Convert currency",
            parameters: {
              type: "object",
              properties: { amount: { type: "number" } },
              required: ["amount"]
            }
          }
        ]
      }
    ])
  })

  it("uses system_input on Gemini 4, user_input on Gemini 3.x, structured outputs, tool_choice, images, and cross-route signature bypass", async () => {
    const transport = scriptedFetch([
      () => completedTextSse("gemini-4-neon", '{"city":"Paris"}'),
      () => completedTextSse("gemini-3.8-flash", "Done.")
    ])
    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-4-neon",
          toolChoice: ToolChoice.NONE,
          responseFormat: {
            name: "city_reply",
            schema: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }
          },
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.developer, content: "Standing rules." },
            {
              role: ROLE.user,
              content: [
                { type: "text", text: "What is in this photo?" },
                { type: "image", media_type: "image/png", data: "aGVsbG8=" }
              ]
            },
            {
              role: ROLE.assistant,
              content: "Checking.",
              tool_calls: [
                {
                  id: "call_other",
                  type: "function",
                  function: { name: "weather", arguments: '{"city":"Paris"}' }
                }
              ],
              origin: {
                provider: "anthropic",
                api: "anthropic-messages",
                model: "claude-sonnet-5-5",
                requested_model: "claude-sonnet-5-5"
              }
            },
            { role: ROLE.tool, tool_call_id: "call_other", content: "18C" }
          ]
        })
      )
    )

    const g4Body = recordOf(transport.requests[0]?.body)
    expect(g4Body.response_mime_type).toBeUndefined()
    expect(g4Body.response_format).toEqual({
      type: "text",
      mime_type: "application/json",
      schema: {
        type: "object",
        properties: { city: { type: "string" } },
        required: ["city"]
      }
    })
    expect(g4Body.generation_config).toBeUndefined()
    expect(recordsOf(g4Body.input)).toEqual([
      { type: "system_input", content: [{ type: "text", text: "Standing rules." }] },
      {
        type: "user_input",
        content: [
          { type: "text", text: "What is in this photo?" },
          { type: "image", data: "aGVsbG8=", mime_type: "image/png" }
        ]
      },
      { type: "thought", signature: SKIP_THOUGHT_SIGNATURE_VALIDATOR },
      { type: "model_output", content: [{ type: "text", text: "Checking." }] },
      {
        type: "function_call",
        id: "call_other",
        name: "weather",
        arguments: { city: "Paris" }
      },
      {
        type: "function_result",
        call_id: "call_other",
        name: "weather",
        result: [{ type: "text", text: "18C" }]
      }
    ])

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-3.8-flash",
          toolChoice: ToolChoice.REQUIRED,
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.developer, content: "Standing rules." },
            { role: ROLE.user, content: "Hi" }
          ]
        })
      )
    )

    const g38Body = recordOf(transport.requests[1]?.body)
    expect(recordOf(g38Body.generation_config).tool_choice).toBe("any")
    expect(recordsOf(g38Body.input)[0]).toEqual({
      type: "user_input",
      content: [{ type: "text", text: "Standing rules." }]
    })
  })

  it("maps incomplete status to length, drops truncated tool JSON, and rejects failed interactions", async () => {
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-neon" }
          },
          {
            event_type: "step.start",
            index: 0,
            step: { type: "function_call", id: "call_trunc", name: "weather", arguments: {} }
          },
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "arguments_delta", arguments: '{"city":"Par' }
          },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "incomplete",
              model: "gemini-4-neon",
              usage: { total_input_tokens: 20, total_output_tokens: 5, total_thought_tokens: 64 }
            }
          }
        ]),
      () =>
        sseResponse([
          {
            event_type: "interaction.completed",
            interaction: { status: "failed", model: "gemini-4-neon" }
          }
        ])
    ])
    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const truncated = completionOf(
      await collect(provider.stream(baseRequest({ model: "gemini-4-neon" })))
    )
    expect(truncated.finish_reason).toBe("length")
    expect(truncated.message.tool_calls).toBeNull()
    expect(truncated.message.provider_state).toBeUndefined()

    await expect(collect(provider.stream(baseRequest({ model: "gemini-4-neon" })))).rejects.toThrow(
      "failed"
    )
  })

  it("preserves step.start text/summaries, zero-arg {}, call signatures, aligned IDs, and excludes truncated calls from replay", async () => {
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-argon" }
          },
          {
            event_type: "step.start",
            index: 0,
            step: { type: "thought", summary: [{ type: "text", text: "Start thought. " }] }
          },
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "thought_summary", content: { type: "text", text: "More thought." } }
          },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "step.start",
            index: 1,
            step: { type: "model_output", content: [{ type: "text", text: "Hello " }] }
          },
          { event_type: "step.delta", index: 1, delta: { type: "text", text: "world." } },
          { event_type: "step.stop", index: 1 },
          {
            event_type: "step.start",
            index: 2,
            step: {
              type: "function_call",
              id: "call_zero",
              name: "current_time",
              arguments: {},
              signature: "sig_fc_zero"
            }
          },
          {
            event_type: "step.delta",
            index: 2,
            delta: { type: "arguments_delta", arguments: "{}" }
          },
          { event_type: "step.stop", index: 2 },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "requires_action",
              model: "gemini-4-argon",
              usage: { total_input_tokens: 15, total_output_tokens: 10, total_thought_tokens: 5 }
            }
          }
        ]),
      () =>
        sseResponse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-argon" }
          },
          {
            event_type: "step.start",
            index: 0,
            step: { type: "thought", signature: "sig_trunc" }
          },
          { event_type: "step.stop", index: 0 },
          {
            event_type: "step.start",
            index: 1,
            step: { type: "function_call", name: "weather", arguments: { city: "Paris" } }
          },
          {
            event_type: "step.delta",
            index: 1,
            delta: { type: "arguments_delta", arguments: '{"city":"Paris"}' }
          },
          { event_type: "step.stop", index: 1 },
          {
            event_type: "step.start",
            index: 2,
            step: { type: "function_call", id: "call_bad", name: "weather", arguments: {} }
          },
          {
            event_type: "step.delta",
            index: 2,
            delta: { type: "arguments_delta", arguments: '{"city":"Lon' }
          },
          { event_type: "step.stop", index: 2 },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "incomplete",
              model: "gemini-4-argon",
              usage: { total_input_tokens: 20, total_output_tokens: 10, total_thought_tokens: 5 },
              steps: [
                { type: "thought", signature: "sig_trunc" },
                {
                  type: "function_call",
                  id: "google_srv_id",
                  name: "weather",
                  arguments: { city: "Paris" }
                },
                {
                  type: "function_call",
                  id: "call_bad",
                  name: "weather",
                  arguments: {}
                }
              ]
            }
          }
        ]),
      () => completedTextSse("gemini-4-argon", "Done.")
    ])

    let generated = 0
    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      generateId: () => `gen_${(generated += 1)}`,
      maxAttempts: 1
    })

    const first = completionOf(
      await collect(provider.stream(baseRequest({ model: "gemini-4-argon" })))
    )
    expect(first.message.reasoning_content).toBe("Start thought. More thought.")
    expect(first.message.content).toBe("Hello world.")
    expect(first.message.provider_state).toEqual({
      [API]: {
        steps: [
          { type: "model_output", content: [{ type: "text", text: "Hello world." }] },
          {
            type: "function_call",
            id: "call_zero",
            name: "current_time",
            arguments: {},
            signature: "sig_fc_zero"
          }
        ]
      }
    })

    const second = completionOf(
      await collect(provider.stream(baseRequest({ model: "gemini-4-argon" })))
    )
    expect(second.finish_reason).toBe("length")
    expect(second.message.tool_calls).toEqual([
      {
        id: "gen_1",
        type: "function",
        function: { name: "weather", arguments: '{"city":"Paris"}' }
      }
    ])
    expect(second.message.provider_state).toEqual({
      [API]: {
        steps: [
          { type: "thought", signature: "sig_trunc" },
          {
            type: "function_call",
            id: "gen_1",
            name: "weather",
            arguments: { city: "Paris" }
          }
        ]
      }
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-4-argon",
          messages: [
            { role: ROLE.user, content: "Weather?" },
            second.message,
            { role: ROLE.tool, tool_call_id: "gen_1", content: "18C" }
          ]
        })
      )
    )
    expect(recordsOf(recordOf(transport.requests[2]?.body).input)).toEqual([
      { type: "user_input", content: [{ type: "text", text: "Weather?" }] },
      { type: "thought", signature: "sig_trunc" },
      { type: "function_call", id: "gen_1", name: "weather", arguments: { city: "Paris" } },
      {
        type: "function_result",
        call_id: "gen_1",
        name: "weather",
        result: [{ type: "text", text: "18C" }]
      }
    ])
  })

  it("coalesces system_input only directly before a turn-leading user_input and falls back to user_input elsewhere", async () => {
    const transport = scriptedFetch([() => completedTextSse("gemini-4-neon", "Ok.")])
    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "gemini-4-neon",
          messages: [
            { role: ROLE.system, content: "Base." },
            { role: ROLE.developer, content: "Rule A" },
            { role: ROLE.developer, content: "Rule B" },
            { role: ROLE.user, content: "First" },
            { role: ROLE.developer, content: "Trailing runtime" },
            { role: ROLE.assistant, content: "Reply", tool_calls: null },
            { role: ROLE.developer, content: "Turn 2 rule" },
            { role: ROLE.user, content: "Second" },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "weather", arguments: '{"city":"Paris"}' }
                }
              ]
            },
            { role: ROLE.tool, tool_call_id: "call_1", content: "18C" },
            { role: ROLE.developer, content: "Step warning" }
          ]
        })
      )
    )

    expect(recordsOf(recordOf(transport.requests[0]?.body).input)).toEqual([
      {
        type: "system_input",
        content: [
          { type: "text", text: "Rule A" },
          { type: "text", text: "Rule B" }
        ]
      },
      { type: "user_input", content: [{ type: "text", text: "First" }] },
      { type: "user_input", content: [{ type: "text", text: "Trailing runtime" }] },
      { type: "model_output", content: [{ type: "text", text: "Reply" }] },
      { type: "system_input", content: [{ type: "text", text: "Turn 2 rule" }] },
      { type: "user_input", content: [{ type: "text", text: "Second" }] },
      { type: "thought", signature: SKIP_THOUGHT_SIGNATURE_VALIDATOR },
      { type: "function_call", id: "call_1", name: "weather", arguments: { city: "Paris" } },
      {
        type: "function_result",
        call_id: "call_1",
        name: "weather",
        result: [{ type: "text", text: "18C" }]
      },
      { type: "user_input", content: [{ type: "text", text: "Step warning" }] }
    ])
  })
})
