import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest, ToolDeclaration, ToolSearch } from "../src/contracts/index.js"
import { CACHE_TTL, SERVICE_TIER, ToolChoice } from "../src/contracts/index.js"
import {
  ANTHROPIC_THINKING_MODE,
  anthropicThinkingMode,
  API,
  enforceCacheTtlOrder,
  hasMandatoryThinking,
  makeAnthropicMessagesProvider,
  makePayload,
  supportsThinkingBlockBinding,
  supportsToolReference,
  type AnthropicThinkingDrop
} from "../src/providers/anthropic-messages/provider.js"
import { collect, completionOf, recordOf, recordsOf, scriptedFetch, sseResponse } from "./kit.js"

const baseRequest = (overrides: Partial<ModelProviderRequest> = {}): ModelProviderRequest => ({
  messages: [
    { role: ROLE.system, content: "Be concise." },
    { role: ROLE.user, content: "Weather in Paris?" }
  ],
  renderInteraction: () => "",
  model: "claude-sonnet-4-6",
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

const okResponse = () =>
  sseResponse([
    {
      type: "message_start",
      message: { model: "claude-sonnet-4-6", usage: { input_tokens: 10 } }
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "Ok." } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
    { type: "message_stop" }
  ])

describe("Anthropic Messages provider", () => {
  it("streams thinking with signature, text, tool_use, and cached usage, then replays thinking only on same route", async () => {
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            type: "message_start",
            message: {
              model: "claude-sonnet-4-6-20260217",
              usage: {
                input_tokens: 100,
                cache_read_input_tokens: 500,
                cache_creation_input_tokens: 50,
                output_tokens: 1
              }
            }
          },
          {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "" }
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "Need city." }
          },
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "sig_abc" }
          },
          { type: "content_block_stop", index: 0 },
          { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
          {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: "Checking." }
          },
          { type: "content_block_stop", index: 1 },
          {
            type: "content_block_start",
            index: 2,
            content_block: { type: "tool_use", id: "toolu_1", name: "weather", input: {} }
          },
          {
            type: "content_block_delta",
            index: 2,
            delta: { type: "input_json_delta", partial_json: '{"city":"Paris"}' }
          },
          { type: "content_block_stop", index: 2 },
          {
            type: "message_delta",
            delta: { stop_reason: "tool_use" },
            usage: { output_tokens: 42 }
          },
          { type: "message_stop" }
        ]),
      () =>
        sseResponse([
          {
            type: "message_start",
            message: {
              model: "claude-sonnet-4-6-20260217",
              usage: { input_tokens: 20, output_tokens: 1 }
            }
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
          { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "18C." } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 5 }
          },
          { type: "message_stop" }
        ])
    ])

    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const firstItems = await collect(provider.stream(baseRequest({ reasoningEffort: "medium" })))
    const first = completionOf(firstItems)

    expect(transport.requests[0]?.url).toBe("https://api.anthropic.com/v1/messages")
    expect(transport.requests[0]?.headers["x-api-key"]).toBe("sk-ant-test")
    expect(transport.requests[0]?.headers["anthropic-version"]).toBe("2023-06-01")
    expect(first.finish_reason).toBe("tool_calls")
    expect(first.usage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 42,
      cache_read_tokens: 500,
      cache_write_tokens: 50,
      cost: undefined
    })
    expect(first.message.provider_state).toEqual({
      [API]: {
        thinking_blocks: [{ type: "thinking", thinking: "Need city.", signature: "sig_abc" }]
      }
    })

    await collect(
      provider.stream(
        baseRequest({
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Weather in Paris?" },
            first.message,
            { role: ROLE.tool, tool_call_id: "toolu_1", content: "18C" }
          ]
        })
      )
    )

    const secondBody = recordOf(transport.requests[1]?.body)
    const sentMessages = secondBody.messages as ReadonlyArray<Readonly<Record<string, unknown>>>
    expect(sentMessages[1]).toEqual({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Need city.", signature: "sig_abc" },
        { type: "text", text: "Checking." },
        { type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Paris" } }
      ]
    })
  })

  it("drops thinking blocks when replaying from another model route", async () => {
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            type: "message_start",
            message: { model: "claude-opus-4-6", usage: { input_tokens: 10 } }
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "Done." } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 2 }
          },
          { type: "message_stop" }
        ])
    ])

    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "claude-opus-4-6",
          messages: [
            { role: ROLE.user, content: "Hi" },
            {
              role: ROLE.assistant,
              content: "Hello",
              tool_calls: null,
              provider_state: {
                [API]: {
                  thinking_blocks: [{ type: "thinking", thinking: "Old", signature: "sig_old" }]
                }
              },
              origin: {
                provider: "anthropic",
                api: API,
                model: "claude-sonnet-4-6",
                requested_model: "claude-sonnet-4-6"
              }
            },
            { role: ROLE.user, content: "Next" }
          ]
        })
      )
    )

    const sentBody = recordOf(transport.requests[0]?.body)
    const sentMessages = recordsOf(sentBody.messages)
    expect(sentMessages[1]).toEqual({
      role: "assistant",
      content: [{ type: "text", text: "Hello" }]
    })
  })

  it("gates toolSearch capabilities and thinking block_binding strictly by model generation", async () => {
    const okSse = () =>
      sseResponse([
        {
          type: "message_start",
          message: { model: "claude-sonnet-5-5", usage: { input_tokens: 10 } }
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "Ok." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
        { type: "message_stop" }
      ])
    const transport = scriptedFetch([okSse, okSse, okSse, okSse, okSse, okSse, okSse])
    const adaptiveProvider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      headers: { "anthropic-beta": "existing-beta-2026-01-01" },
      fetch: transport.fetch,
      maxAttempts: 1
    })
    const budgetProvider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      thinkingMode: ANTHROPIC_THINKING_MODE.budget,
      fetch: transport.fetch,
      maxAttempts: 1
    })

    expect(supportsToolReference("claude-sonnet-5-5")).toBe(true)
    expect(supportsToolReference("claude-sonnet-5-5[1m]")).toBe(true)
    expect(supportsToolReference("us.anthropic.claude-sonnet-5-5-v1:0")).toBe(true)
    expect(supportsToolReference("claude-sonnet-4-6")).toBe(true)
    expect(supportsToolReference("claude-haiku-5-5")).toBe(false)
    expect(supportsToolReference("claude-haiku-4-5-20251001")).toBe(false)
    expect(supportsToolReference("claude-3-7-sonnet-20250219")).toBe(false)
    expect(supportsToolReference("custom-proxy-model")).toBe(false)
    expect(supportsThinkingBlockBinding("claude-sonnet-5-5")).toBe(true)
    expect(supportsThinkingBlockBinding("claude-sonnet-5-5[1m]")).toBe(true)
    expect(supportsThinkingBlockBinding("us.anthropic.claude-sonnet-5-5-v1:0")).toBe(true)
    expect(supportsThinkingBlockBinding("claude-fable-5-1")).toBe(true)
    expect(supportsThinkingBlockBinding("claude-mythos-5-1")).toBe(false)
    expect(supportsThinkingBlockBinding("claude-opus-5")).toBe(false)
    expect(supportsThinkingBlockBinding("claude-sonnet-4-6")).toBe(false)
    expect(supportsThinkingBlockBinding("custom-proxy-model")).toBe(false)
    expect(hasMandatoryThinking("claude-opus-5-5")).toBe(true)
    expect(hasMandatoryThinking("claude-opus-5.5")).toBe(true)
    expect(hasMandatoryThinking("claude-sonnet-5-5[1m]")).toBe(true)
    expect(hasMandatoryThinking("claude-opus-6[1m]")).toBe(true)
    expect(hasMandatoryThinking("claude-haiku-5-5")).toBe(false)
    expect(hasMandatoryThinking("claude-opus-5-0")).toBe(false)
    expect(hasMandatoryThinking("claude-sonnet-4-6")).toBe(false)
    expect(anthropicThinkingMode("claude-opus-5.5")).toBe(ANTHROPIC_THINKING_MODE.adaptive)
    expect(anthropicThinkingMode("claude-opus-6[1m]")).toBe(ANTHROPIC_THINKING_MODE.adaptive)
    expect(anthropicThinkingMode("claude-sonnet-4-5")).toBe(ANTHROPIC_THINKING_MODE.budget)
    expect(anthropicThinkingMode("claude-3-5-sonnet")).toBe(ANTHROPIC_THINKING_MODE.none)

    expect(await adaptiveProvider.capabilities?.("claude-sonnet-5-5")).toMatchObject({
      toolSearch: "client"
    })
    expect(await adaptiveProvider.capabilities?.("claude-haiku-5-5")).toMatchObject({
      toolSearch: "none"
    })
    expect(await adaptiveProvider.capabilities?.("custom-proxy-model")).toMatchObject({
      toolSearch: "none"
    })

    await collect(
      adaptiveProvider.stream(
        baseRequest({ model: "claude-sonnet-5-5", reasoningEffort: "medium" })
      )
    )
    expect(recordOf(transport.requests[0]?.body).thinking).toEqual({
      type: "adaptive",
      block_binding: { prefix_mismatch_behavior: "drop_block" }
    })
    expect(transport.requests[0]?.headers["anthropic-beta"]).toBe(
      "existing-beta-2026-01-01,thinking-binding-controls-2026-08-01"
    )

    await collect(adaptiveProvider.stream(baseRequest({ model: "claude-sonnet-5-5" })))
    expect(recordOf(transport.requests[1]?.body).thinking).toEqual({
      type: "adaptive",
      block_binding: { prefix_mismatch_behavior: "drop_block" }
    })
    expect(recordOf(transport.requests[1]?.body).output_config).toBeUndefined()
    expect(transport.requests[1]?.headers["anthropic-beta"]).toBe(
      "existing-beta-2026-01-01,thinking-binding-controls-2026-08-01"
    )

    await collect(
      adaptiveProvider.stream(baseRequest({ model: "claude-sonnet-5-5", reasoningEffort: "none" }))
    )
    expect(recordOf(transport.requests[2]?.body).thinking).toBeUndefined()
    expect(transport.requests[2]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    await collect(
      adaptiveProvider.stream(
        baseRequest({ model: "claude-sonnet-5-5", toolChoice: ToolChoice.REQUIRED })
      )
    )
    expect(recordOf(transport.requests[3]?.body).thinking).toBeUndefined()
    expect(transport.requests[3]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    await collect(
      adaptiveProvider.stream(
        baseRequest({ model: "claude-sonnet-4-6", reasoningEffort: "medium" })
      )
    )
    expect(recordOf(transport.requests[4]?.body).thinking).toEqual({ type: "adaptive" })
    expect(transport.requests[4]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    await collect(
      adaptiveProvider.stream(
        baseRequest({ model: "claude-mythos-5-1", reasoningEffort: "medium" })
      )
    )
    expect(recordOf(transport.requests[5]?.body).thinking).toEqual({ type: "adaptive" })
    expect(transport.requests[5]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    await collect(
      budgetProvider.stream(baseRequest({ model: "claude-sonnet-5-5", reasoningEffort: "medium" }))
    )
    expect(recordOf(transport.requests[6]?.body).thinking).toEqual({
      type: "enabled",
      budget_tokens: 8_192
    })
    expect(transport.requests[6]?.headers["anthropic-beta"]).toBeUndefined()
  })

  it("loads tool_search discoveries via defer_loading and tool_reference without mutating the cached non-deferred tool prefix", async () => {
    const emailTool: ToolDeclaration = {
      name: "email_send",
      description: "Send an email",
      parameters: { type: "object", properties: { to: { type: "string" } }, required: ["to"] }
    }
    const summaryTool: ToolDeclaration = {
      name: "set_chat_summary",
      description: "Save chat summary",
      parameters: { type: "object", properties: { title: { type: "string" } }, required: ["title"] }
    }
    const byName = new Map<string, ToolDeclaration>([
      [emailTool.name, emailTool],
      [summaryTool.name, summaryTool]
    ])
    const toolSearch: ToolSearch = {
      description: "Search deferred tools",
      catalogListing: "- other: email_send, set_chat_summary",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      },
      search: () => ({ tools: [emailTool], matched: ["email_send"], alreadyLoaded: [] }),
      lookup: (names) => names.flatMap((name) => byName.get(name) ?? [])
    }

    const okSse = () =>
      sseResponse([
        {
          type: "message_start",
          message: { model: "claude-sonnet-5-5", usage: { input_tokens: 10 } }
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "Ok." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
        { type: "message_stop" }
      ])
    const transport = scriptedFetch([okSse, okSse, okSse, okSse])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "claude-sonnet-5-5",
          reasoningEffort: "medium",
          deferredTools: [emailTool, summaryTool],
          toolSearch
        })
      )
    )

    const turn1Tools = recordsOf(recordOf(transport.requests[0]?.body).tools)
    expect(turn1Tools).toEqual([
      {
        name: "weather",
        description: "Get weather",
        input_schema: {
          type: "object",
          properties: { city: { type: "string" } },
          required: ["city"]
        }
      },
      {
        name: "tool_search",
        description: "Search deferred tools",
        input_schema: {
          type: "object",
          properties: { query: { type: "string" } },
          required: ["query"]
        },
        cache_control: { type: "ephemeral" }
      },
      {
        name: "email_send",
        description: "Send an email",
        input_schema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
        defer_loading: true
      },
      {
        name: "set_chat_summary",
        description: "Save chat summary",
        input_schema: {
          type: "object",
          properties: { title: { type: "string" } },
          required: ["title"]
        },
        defer_loading: true
      }
    ])
    expect(transport.requests[0]?.headers["anthropic-beta"]).toBe(
      "advanced-tool-use-2025-11-20,thinking-binding-controls-2026-08-01"
    )

    await collect(
      provider.stream(
        baseRequest({
          model: "claude-sonnet-5-5",
          reasoningEffort: "medium",
          deferredTools: [emailTool, summaryTool],
          toolSearch,
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Email Alice" },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: null,
              provider_tool_calls: [
                {
                  id: "toolu_search_1",
                  name: "tool_search",
                  arguments: { query: "email" },
                  result: "Loaded email_send",
                  loaded_tool_names: ["email_send"]
                }
              ],
              provider_state: {
                [API]: {
                  thinking_blocks: [
                    { type: "thinking", thinking: "Find email tool", signature: "sig_1" }
                  ]
                }
              },
              origin: {
                provider: "anthropic",
                api: API,
                model: "claude-sonnet-5-5",
                requested_model: "claude-sonnet-5-5"
              }
            }
          ]
        })
      )
    )

    const turn2Body = recordOf(transport.requests[1]?.body)
    const turn2Tools = recordsOf(turn2Body.tools)
    expect(turn2Tools).toEqual(turn1Tools)
    expect(recordsOf(turn2Body.messages)[2]).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_search_1",
          content: [{ type: "tool_reference", tool_name: "email_send" }],
          cache_control: { type: "ephemeral" }
        }
      ]
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "claude-sonnet-5-5",
          reasoningEffort: "medium",
          deferredTools: [emailTool, summaryTool],
          toolSearch,
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Summarize" },
            { role: ROLE.developer, content: "", loaded_tools: ["set_chat_summary"] },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: null,
              provider_tool_calls: [
                {
                  id: "toolu_search_2",
                  name: "tool_search",
                  arguments: { query: "summary email" },
                  result: "Loaded set_chat_summary, email_send",
                  loaded_tool_names: ["set_chat_summary", "email_send"]
                }
              ]
            }
          ]
        })
      )
    )

    const turn3Body = recordOf(transport.requests[2]?.body)
    const turn3Tools = recordsOf(turn3Body.tools)
    expect(turn3Tools[2]).toEqual({
      name: "set_chat_summary",
      description: "Save chat summary",
      input_schema: {
        type: "object",
        properties: { title: { type: "string" } },
        required: ["title"]
      },
      cache_control: { type: "ephemeral" }
    })
    expect(turn3Tools[3]).toEqual({
      name: "email_send",
      description: "Send an email",
      input_schema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
      defer_loading: true
    })
    expect(recordsOf(turn3Body.messages)[2]).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_search_2",
          content: [{ type: "tool_reference", tool_name: "email_send" }],
          cache_control: { type: "ephemeral" }
        }
      ]
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "claude-sonnet-5-5",
          reasoningEffort: "medium",
          deferredTools: [emailTool, summaryTool],
          toolSearch,
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.user, content: "Reload email" },
            { role: ROLE.developer, content: "", loaded_tools: ["email_send"] },
            { role: ROLE.developer, content: "", removed_tools: ["email_send"] },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: null,
              provider_tool_calls: [
                {
                  id: "toolu_search_3",
                  name: "tool_search",
                  arguments: { query: "email" },
                  result: "Loaded email_send",
                  loaded_tool_names: ["email_send"]
                }
              ]
            }
          ]
        })
      )
    )

    const turn4Body = recordOf(transport.requests[3]?.body)
    const turn4Tools = recordsOf(turn4Body.tools)
    expect(turn4Tools).toEqual(turn1Tools)
    expect(recordsOf(turn4Body.messages)[2]).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_search_3",
          content: [{ type: "tool_reference", tool_name: "email_send" }],
          cache_control: { type: "ephemeral" }
        }
      ]
    })
  })

  it("reports only the final thinking_dropped list from input_transformations at stream completion", async () => {
    const drops: Array<ReadonlyArray<AnthropicThinkingDrop>> = []
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            type: "message_start",
            message: {
              model: "claude-sonnet-5-5",
              usage: { input_tokens: 10 },
              input_transformations: [
                {
                  type: "thinking_dropped",
                  path: "messages.108.content.0",
                  reason: "prefix_binding_mismatch"
                }
              ]
            }
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "Ok." } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 2 },
            input_transformations: [
              {
                type: "thinking_dropped",
                path: "messages.108.content.0",
                reason: "prefix_binding_mismatch"
              }
            ]
          },
          { type: "message_stop" }
        ]),
      () =>
        sseResponse([
          {
            type: "message_start",
            message: {
              model: "claude-sonnet-5-5",
              usage: { input_tokens: 10 },
              input_transformations: [
                {
                  type: "thinking_dropped",
                  path: "messages.12.content.0",
                  reason: "prefix_binding_mismatch"
                }
              ]
            }
          },
          { type: "content_block_start", index: 0, content_block: { type: "text", text: "Ok." } },
          { type: "content_block_stop", index: 0 },
          {
            type: "message_delta",
            delta: { stop_reason: "end_turn" },
            usage: { output_tokens: 2 },
            input_transformations: []
          },
          { type: "message_stop" }
        ])
    ])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1,
      onThinkingDropped: (batch) => drops.push(batch)
    })

    await collect(provider.stream(baseRequest({ model: "claude-sonnet-5-5" })))
    await collect(provider.stream(baseRequest({ model: "claude-sonnet-5-5" })))

    expect(drops).toEqual([[{ path: "messages.108.content.0", reason: "prefix_binding_mismatch" }]])
  })

  it("gates fast mode by Opus version, omits beta on Opus 5+, and applies the requested 1h ttl to every breakpoint", async () => {
    const ok = () =>
      sseResponse([
        {
          type: "message_start",
          message: { model: "claude-opus-4-6", usage: { input_tokens: 10 } }
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "Ok." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
        { type: "message_stop" }
      ])
    const transport = scriptedFetch([ok, ok, ok, ok])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    await collect(
      provider.stream(
        baseRequest({
          model: "claude-opus-4-6",
          serviceTier: SERVICE_TIER.fast,
          cacheTtl: CACHE_TTL.long
        })
      )
    )
    await collect(
      provider.stream(
        baseRequest({
          model: "claude-opus-5-5",
          serviceTier: SERVICE_TIER.fast,
          cacheTtl: CACHE_TTL.long
        })
      )
    )
    await collect(
      provider.stream(
        baseRequest({
          model: "claude-opus-4-7",
          serviceTier: SERVICE_TIER.fast
        })
      )
    )
    await collect(
      provider.stream(
        baseRequest({
          model: "claude-sonnet-4-6",
          serviceTier: SERVICE_TIER.fast
        })
      )
    )

    const opus46Body = recordOf(transport.requests[0]?.body)
    expect(opus46Body.speed).toBe("fast")
    expect(transport.requests[0]?.headers["anthropic-beta"]).toContain("fast-mode-2026-02-01")
    expect(recordsOf(opus46Body.system)[0]?.cache_control).toEqual({
      type: "ephemeral",
      ttl: "1h"
    })
    const opus46Tail = recordsOf(opus46Body.messages).at(-1)
    expect(recordsOf(opus46Tail?.content).at(-1)?.cache_control).toEqual({
      type: "ephemeral",
      ttl: "1h"
    })

    const opus55Body = recordOf(transport.requests[1]?.body)
    expect(opus55Body.speed).toBe("fast")
    expect(transport.requests[1]?.headers["anthropic-beta"] ?? "").not.toContain(
      "fast-mode-2026-02-01"
    )

    const opus47Body = recordOf(transport.requests[2]?.body)
    expect(opus47Body.speed).toBeUndefined()

    const sonnetBody = recordOf(transport.requests[3]?.body)
    expect(sonnetBody.speed).toBeUndefined()
    expect(recordsOf(sonnetBody.system)[0]?.cache_control).toEqual({ type: "ephemeral" })
    const sonnetTail = recordsOf(sonnetBody.messages).at(-1)
    expect(recordsOf(sonnetTail?.content).at(-1)?.cache_control).toEqual({ type: "ephemeral" })
  })

  it("puts the fourth breakpoint at the end of the leading static developer prefix", async () => {
    const transport = scriptedFetch([okResponse, okResponse, okResponse])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })
    const longCache = { type: "ephemeral", ttl: "1h" }
    const shortCache = { type: "ephemeral" }

    await collect(
      provider.stream(
        baseRequest({
          cacheTtl: CACHE_TTL.long,
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.developer, content: "Static rules", cache_breakpoint: true },
            { role: ROLE.developer, content: "Today is Friday" },
            { role: ROLE.user, content: "Hi" },
            { role: ROLE.developer, content: "Reminder", cache_breakpoint: true },
            { role: ROLE.assistant, content: "Hello", tool_calls: null },
            { role: ROLE.user, content: "Weather?" }
          ]
        })
      )
    )
    const marked = recordOf(transport.requests[0]?.body)
    expect(marked.system).toEqual([{ type: "text", text: "Be concise.", cache_control: longCache }])
    expect(recordsOf(marked.tools).map((tool) => tool.cache_control)).toEqual([longCache])
    expect(marked.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Static rules", cache_control: longCache },
          { type: "text", text: "Today is Friday" },
          { type: "text", text: "Hi" },
          { type: "text", text: "Reminder" }
        ]
      },
      { role: "assistant", content: [{ type: "text", text: "Hello" }] },
      { role: "user", content: [{ type: "text", text: "Weather?", cache_control: longCache }] }
    ])

    await collect(
      provider.stream(
        baseRequest({
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.developer, content: "Static rules" },
            { role: ROLE.developer, content: "Today is Friday" },
            { role: ROLE.user, content: "Hi" }
          ]
        })
      )
    )
    expect(recordOf(transport.requests[1]?.body).messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Static rules" },
          { type: "text", text: "Today is Friday", cache_control: shortCache },
          { type: "text", text: "Hi", cache_control: shortCache }
        ]
      }
    ])

    await collect(
      provider.stream(
        baseRequest({
          messages: [
            { role: ROLE.system, content: "Be concise." },
            { role: ROLE.developer, content: "Static rules" },
            { role: ROLE.developer, content: "", cache_breakpoint: true },
            { role: ROLE.developer, content: "Today is Friday" },
            { role: ROLE.user, content: "Hi" }
          ]
        })
      )
    )
    expect(recordOf(transport.requests[2]?.body).messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Static rules", cache_control: shortCache },
          { type: "text", text: "Today is Friday" },
          { type: "text", text: "Hi", cache_control: shortCache }
        ]
      }
    ])
  })

  it("keeps session and Space context beyond the shared static breakpoint", () => {
    const payload = makePayload(
      baseRequest({
        cacheTtl: CACHE_TTL.long,
        messages: [
          { role: ROLE.system, content: "System" },
          { role: ROLE.developer, content: "Space-private context", cache_breakpoint: false },
          {
            role: ROLE.developer,
            content: "Late marker cannot cross the boundary",
            cache_breakpoint: true
          },
          { role: ROLE.user, content: "Go" }
        ]
      }),
      {
        providerId: "anthropic",
        label: "anthropic",
        thinkingMode: ANTHROPIC_THINKING_MODE.adaptive,
        structuredOutput: true,
        imageInput: true,
        defaultMaxTokens: 1_024
      }
    )
    expect(payload.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Space-private context" },
          { type: "text", text: "Late marker cannot cross the boundary" },
          { type: "text", text: "Go", cache_control: { type: "ephemeral", ttl: "1h" } }
        ]
      }
    ])
  })

  it("sends every breakpoint at 5m when the long ttl is off for the model", () => {
    const payload = makePayload(
      baseRequest({
        cacheTtl: CACHE_TTL.long,
        messages: [
          { role: ROLE.system, content: "Be concise." },
          { role: ROLE.developer, content: "Static rules" },
          { role: ROLE.user, content: "Hi" }
        ]
      }),
      {
        providerId: "anthropic",
        label: "anthropic",
        thinkingMode: ANTHROPIC_THINKING_MODE.adaptive,
        structuredOutput: true,
        imageInput: true,
        defaultMaxTokens: 1_024
      },
      { longCacheTtl: false }
    )
    const shortCache = { type: "ephemeral" }
    expect(payload.system).toEqual([
      { type: "text", text: "Be concise.", cache_control: shortCache }
    ])
    expect(payload.tools?.map((tool) => tool.cache_control)).toEqual([shortCache])
    expect(payload.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "Static rules", cache_control: shortCache },
          { type: "text", text: "Hi", cache_control: shortCache }
        ]
      }
    ])
  })

  it("never lets a 1h breakpoint follow a 5m breakpoint", () => {
    const longCache: { readonly type: "ephemeral"; readonly ttl: "1h" } = {
      type: "ephemeral",
      ttl: "1h"
    }
    const shortCache: { readonly type: "ephemeral" } = { type: "ephemeral" }
    const tool = { name: "weather", description: "Get weather", input_schema: {} }
    expect(
      enforceCacheTtlOrder({
        model: "claude-sonnet-4-6",
        max_tokens: 1_024,
        stream: true,
        tools: [{ ...tool, cache_control: longCache }],
        system: [{ type: "text", text: "Be concise.", cache_control: shortCache }],
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "Static rules", cache_control: longCache },
              { type: "text", text: "Hi" }
            ]
          },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "Hm", signature: "sig" },
              { type: "text", text: "Hello", cache_control: longCache }
            ]
          }
        ]
      })
    ).toEqual({
      model: "claude-sonnet-4-6",
      max_tokens: 1_024,
      stream: true,
      tools: [{ ...tool, cache_control: longCache }],
      system: [{ type: "text", text: "Be concise.", cache_control: shortCache }],
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "Static rules", cache_control: shortCache },
            { type: "text", text: "Hi" }
          ]
        },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Hm", signature: "sig" },
            { type: "text", text: "Hello", cache_control: shortCache }
          ]
        }
      ]
    })
  })
})
