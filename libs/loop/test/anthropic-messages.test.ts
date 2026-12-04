import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest, ToolDeclaration, ToolSearch } from "../src/contracts/index.js"
import { ToolChoice } from "../src/contracts/index.js"
import {
  ANTHROPIC_THINKING_MODE,
  API,
  makeAnthropicMessagesProvider,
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
      prompt_tokens: 650,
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
    const transport = scriptedFetch([okSse, okSse, okSse, okSse])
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
    expect(supportsToolReference("claude-sonnet-4-6")).toBe(true)
    expect(supportsToolReference("claude-haiku-5-5")).toBe(false)
    expect(supportsToolReference("claude-haiku-4-5-20251001")).toBe(false)
    expect(supportsToolReference("claude-3-7-sonnet-20250219")).toBe(false)
    expect(supportsThinkingBlockBinding("claude-sonnet-5-5")).toBe(true)
    expect(supportsThinkingBlockBinding("claude-fable-5-1")).toBe(true)
    expect(supportsThinkingBlockBinding("claude-mythos-5-1")).toBe(false)
    expect(supportsThinkingBlockBinding("claude-opus-5")).toBe(false)
    expect(supportsThinkingBlockBinding("claude-sonnet-4-6")).toBe(false)

    expect(await adaptiveProvider.capabilities?.("claude-sonnet-5-5")).toMatchObject({
      toolSearch: "client"
    })
    expect(await adaptiveProvider.capabilities?.("claude-haiku-5-5")).toMatchObject({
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

    await collect(
      adaptiveProvider.stream(
        baseRequest({ model: "claude-sonnet-4-6", reasoningEffort: "medium" })
      )
    )
    expect(recordOf(transport.requests[1]?.body).thinking).toEqual({ type: "adaptive" })
    expect(transport.requests[1]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    await collect(
      adaptiveProvider.stream(
        baseRequest({ model: "claude-mythos-5-1", reasoningEffort: "medium" })
      )
    )
    expect(recordOf(transport.requests[2]?.body).thinking).toEqual({ type: "adaptive" })
    expect(transport.requests[2]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    await collect(
      budgetProvider.stream(baseRequest({ model: "claude-sonnet-5-5", reasoningEffort: "medium" }))
    )
    expect(recordOf(transport.requests[3]?.body).thinking).toEqual({
      type: "enabled",
      budget_tokens: 8_192
    })
    expect(transport.requests[3]?.headers["anthropic-beta"]).toBeUndefined()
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
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      },
      search: () => ({ text: "Loaded email_send", names: ["email_send"] }),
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
    const transport = scriptedFetch([okSse, okSse, okSse])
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
    expect(turn2Tools.slice(0, 2)).toEqual(turn1Tools)
    expect(turn2Tools[2]).toEqual({
      name: "email_send",
      description: "Send an email",
      input_schema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
      defer_loading: true
    })
    expect(recordsOf(turn2Body.messages)[2]).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_search_1",
          content: [
            { type: "text", text: "Loaded email_send" },
            { type: "tool_reference", tool_name: "email_send" }
          ],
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
          content: [
            { type: "text", text: "Loaded set_chat_summary, email_send" },
            { type: "tool_reference", tool_name: "email_send" }
          ],
          cache_control: { type: "ephemeral" }
        }
      ]
    })
  })

  it("reports thinking_dropped entries from input_transformations without duplicating", async () => {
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
        ])
    ])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1,
      onThinkingDropped: (batch) => drops.push(batch)
    })

    await collect(provider.stream(baseRequest({ model: "claude-sonnet-5-5" })))

    expect(drops).toEqual([[{ path: "messages.108.content.0", reason: "prefix_binding_mismatch" }]])
  })

  it("strips replayed thinking and retries once on a 400 invalid thinking signature error", async () => {
    const signatureError = () =>
      new Response(
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message:
              'messages.108.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header. The `tools` list differs from the one this block was created with.'
          }
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      )
    const okSse = () =>
      sseResponse([
        {
          type: "message_start",
          message: { model: "claude-sonnet-5-5", usage: { input_tokens: 10 } }
        },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "text", text: "Recovered." }
        },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
        { type: "message_stop" }
      ])
    const transport = scriptedFetch([signatureError, okSse, signatureError, okSse])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const newTurnItems = await collect(
      provider.stream(
        baseRequest({
          model: "claude-sonnet-5-5",
          messages: [
            { role: ROLE.user, content: "First" },
            {
              role: ROLE.assistant,
              content: "Reply",
              tool_calls: null,
              provider_state: {
                [API]: {
                  thinking_blocks: [
                    { type: "thinking", thinking: "Stale", signature: "sig_stale" },
                    { type: "redacted_thinking", data: "opaque_stale" }
                  ]
                }
              },
              origin: {
                provider: "anthropic",
                api: API,
                model: "claude-sonnet-5-5",
                requested_model: "claude-sonnet-5-5"
              }
            },
            { role: ROLE.user, content: "Chat summaries started" }
          ]
        })
      )
    )

    expect(completionOf(newTurnItems).message.content).toBe("Recovered.")
    expect(newTurnItems.some((item) => item._tag === "ProviderStreamRetry")).toBe(true)
    expect(transport.requests).toHaveLength(2)
    expect(recordOf(transport.requests[1]?.body).messages).toEqual([
      { role: "user", content: [{ type: "text", text: "First" }] },
      { role: "assistant", content: [{ type: "text", text: "Reply" }] },
      {
        role: "user",
        content: [
          { type: "text", text: "Chat summaries started", cache_control: { type: "ephemeral" } }
        ]
      }
    ])

    const toolLoopItems = await collect(
      provider.stream(
        baseRequest({
          model: "claude-sonnet-5-5",
          reasoningEffort: "medium",
          messages: [
            { role: ROLE.user, content: "Weather in Paris?" },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: [
                {
                  id: "toolu_1",
                  type: "function",
                  function: { name: "weather", arguments: '{"city":"Paris"}' }
                }
              ],
              provider_state: {
                [API]: {
                  thinking_blocks: [{ type: "thinking", thinking: "Stale", signature: "sig_stale" }]
                }
              },
              origin: {
                provider: "anthropic",
                api: API,
                model: "claude-sonnet-5-5",
                requested_model: "claude-sonnet-5-5"
              }
            },
            { role: ROLE.tool, tool_call_id: "toolu_1", content: "18C" }
          ]
        })
      )
    )

    expect(completionOf(toolLoopItems).message.content).toBe("Recovered.")
    expect(transport.requests).toHaveLength(4)
    const retryToolLoopBody = recordOf(transport.requests[3]?.body)
    expect(retryToolLoopBody.thinking).toBeUndefined()
    expect(retryToolLoopBody.output_config).toBeUndefined()
    expect(retryToolLoopBody.messages).toEqual([
      { role: "user", content: [{ type: "text", text: "Weather in Paris?" }] },
      {
        role: "assistant",
        content: [{ type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Paris" } }]
      },
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_1",
            content: "18C",
            cache_control: { type: "ephemeral" }
          }
        ]
      }
    ])
  })

  it("falls back when an endpoint rejects block_binding or tool_reference, and does not retry unrelated 400s", async () => {
    const emailTool: ToolDeclaration = {
      name: "email_send",
      description: "Send an email",
      parameters: { type: "object", properties: { to: { type: "string" } }, required: ["to"] }
    }
    const toolSearch: ToolSearch = {
      description: "Search deferred tools",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      },
      search: () => ({ text: "Loaded email_send", names: ["email_send"] }),
      lookup: (names) => (names.includes("email_send") ? [emailTool] : [])
    }
    const unsupportedToolRef = () =>
      new Response(
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message:
              "Unexpected value(s) `advanced-tool-use-2025-11-20` for the `anthropic-beta` header"
          }
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      )
    const unsupportedBinding = () =>
      new Response(
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "thinking.block_binding: Extra inputs are not permitted"
          }
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      )
    const unrelatedBadRequest = () =>
      new Response(
        JSON.stringify({
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "max_tokens: must be less than or equal to 8192"
          }
        }),
        { status: 400, headers: { "content-type": "application/json" } }
      )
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
    const transport = scriptedFetch([
      unsupportedToolRef,
      unsupportedBinding,
      okSse,
      unrelatedBadRequest
    ])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const request = baseRequest({
      model: "claude-sonnet-5-5",
      reasoningEffort: "medium",
      deferredTools: [emailTool],
      toolSearch,
      messages: [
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
              thinking_blocks: [{ type: "thinking", thinking: "Step", signature: "sig_1" }]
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

    const items = await collect(provider.stream(request))
    expect(completionOf(items).message.content).toBe("Ok.")
    expect(transport.requests).toHaveLength(3)

    const finalBody = recordOf(transport.requests[2]?.body)
    expect(finalBody.thinking).toEqual({ type: "adaptive" })
    expect(transport.requests[2]?.headers["anthropic-beta"]).toBeUndefined()
    expect(recordsOf(finalBody.tools)[2]).toEqual({
      name: "email_send",
      description: "Send an email",
      input_schema: { type: "object", properties: { to: { type: "string" } }, required: ["to"] },
      cache_control: { type: "ephemeral" }
    })
    expect(recordsOf(finalBody.messages)[2]).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_search_1",
          content: "Loaded email_send",
          cache_control: { type: "ephemeral" }
        }
      ]
    })

    await expect(collect(provider.stream(request))).rejects.toThrow("max_tokens")
    expect(transport.requests).toHaveLength(4)
  })
})
