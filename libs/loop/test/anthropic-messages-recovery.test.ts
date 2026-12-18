import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest, ToolDeclaration, ToolSearch } from "../src/contracts/index.js"
import { CACHE_TTL, SERVICE_TIER, ToolChoice } from "../src/contracts/index.js"
import { API, makeAnthropicMessagesProvider } from "../src/providers/anthropic-messages/provider.js"
import { collect, completionOf, recordOf, recordsOf, scriptedFetch, sseResponse } from "./kit.js"

const baseRequest = (overrides: Partial<ModelProviderRequest> = {}): ModelProviderRequest => ({
  messages: [
    { role: ROLE.system, content: "Be concise." },
    { role: ROLE.user, content: "Weather in Paris?" }
  ],
  renderInteraction: () => "",
  model: "claude-sonnet-5-5",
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

const okSse = (text = "Ok.") =>
  sseResponse([
    {
      type: "message_start",
      message: { model: "claude-sonnet-5-5", usage: { input_tokens: 10 } }
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
    { type: "message_stop" }
  ])

const badRequest = (message: string) =>
  new Response(
    JSON.stringify({
      type: "error",
      error: { type: "invalid_request_error", message }
    }),
    { status: 400, headers: { "content-type": "application/json" } }
  )

describe("Anthropic Messages provider recovery", () => {
  it("strips replayed thinking and retries once on a 400 invalid thinking signature error", async () => {
    const signatureError = () =>
      badRequest(
        'messages.108.content.0: Invalid `signature` in `thinking` block. The block is bound to a different conversation. Remove the block, or set `thinking.block_binding.prefix_mismatch_behavior` to "drop_block". That setting requires the `thinking-binding-controls-2026-08-01` value in the `anthropic-beta` header. The `tools` list differs from the one this block was created with.'
      )
    const recovered = () => okSse("Recovered.")
    const transport = scriptedFetch([signatureError, recovered, signatureError, recovered])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const newTurnItems = await collect(
      provider.stream(
        baseRequest({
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
                  thinking_blocks: [
                    { type: "thinking", thinking: "Stale", signature: "sig_stale_2" }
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
      catalogListing: "- other: email_send",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      },
      search: () => ({ tools: [emailTool], matched: ["email_send"], alreadyLoaded: [] }),
      lookup: (names) => (names.includes("email_send") ? [emailTool] : [])
    }
    const transport = scriptedFetch([
      () =>
        badRequest(
          "Unexpected value(s) `advanced-tool-use-2025-11-20` for the `anthropic-beta` header"
        ),
      () => badRequest("thinking.block_binding: Extra inputs are not permitted"),
      () => okSse(),
      () => badRequest("max_tokens: must be less than or equal to 8192")
    ])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const request = baseRequest({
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

  it("remembers rejected betas, strips caller-supplied rejected betas, and remembers rejected signatures per prefix scope", async () => {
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
    const toolSearch: ToolSearch = {
      description: "Search deferred tools",
      catalogListing: "- other: email_send",
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"]
      },
      search: () => ({ tools: [emailTool], matched: ["email_send"], alreadyLoaded: [] }),
      lookup: (names) => (names.includes("email_send") ? [emailTool] : [])
    }
    const transport = scriptedFetch([
      () =>
        badRequest("Unexpected value `advanced-tool-use-2025-11-20` for `anthropic-beta` header"),
      () =>
        badRequest(
          "Unexpected value `thinking-binding-controls-2026-08-01` for `anthropic-beta` header"
        ),
      () => okSse(),
      () => okSse(),
      () => badRequest("messages.1.content.0: Invalid `signature` in `thinking` block."),
      () => okSse(),
      () => okSse(),
      () => okSse(),
      () => okSse()
    ])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      headers: {
        "Anthropic-Beta": "existing-beta-2026-01-01,thinking-binding-controls-2026-08-01"
      },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const initialItems = await collect(
      provider.stream(
        baseRequest({
          deferredTools: [emailTool],
          toolSearch
        })
      )
    )
    expect(completionOf(initialItems).message.content).toBe("Ok.")
    expect(transport.requests).toHaveLength(3)
    expect(recordOf(transport.requests[2]?.body).thinking).toBeUndefined()
    expect(transport.requests[2]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    await collect(
      provider.stream(
        baseRequest({
          deferredTools: [emailTool],
          toolSearch
        })
      )
    )
    expect(transport.requests).toHaveLength(4)
    expect(recordOf(transport.requests[3]?.body).thinking).toBeUndefined()
    expect(transport.requests[3]?.headers["anthropic-beta"]).toBe("existing-beta-2026-01-01")

    const parentAssistant = {
      role: ROLE.assistant,
      content: null,
      tool_calls: [
        {
          id: "toolu_1",
          type: "function" as const,
          function: { name: "weather", arguments: '{"city":"Paris"}' }
        }
      ],
      provider_state: {
        [API]: {
          thinking_blocks: [{ type: "thinking", thinking: "Parent", signature: "sig_parent" }]
        }
      },
      origin: {
        provider: "anthropic",
        api: API,
        model: "claude-sonnet-5-5",
        requested_model: "claude-sonnet-5-5"
      }
    }
    const forkTools = [...baseRequest().tools, summaryTool]

    await collect(
      provider.stream(
        baseRequest({
          reasoningEffort: "medium",
          tools: forkTools,
          messages: [
            { role: ROLE.user, content: "Weather in Paris?" },
            parentAssistant,
            { role: ROLE.tool, tool_call_id: "toolu_1", content: "18C" }
          ]
        })
      )
    )
    expect(transport.requests).toHaveLength(6)

    await collect(
      provider.stream(
        baseRequest({
          reasoningEffort: "medium",
          tools: forkTools,
          messages: [
            { role: ROLE.user, content: "Weather in Paris?" },
            parentAssistant,
            { role: ROLE.tool, tool_call_id: "toolu_1", content: "18C" },
            {
              role: ROLE.assistant,
              content: null,
              tool_calls: [
                {
                  id: "toolu_2",
                  type: "function",
                  function: { name: "set_chat_summary", arguments: '{"title":"Paris"}' }
                }
              ],
              origin: {
                provider: "anthropic",
                api: API,
                model: "claude-sonnet-5-5",
                requested_model: "claude-sonnet-5-5"
              }
            },
            { role: ROLE.tool, tool_call_id: "toolu_2", content: "Saved" }
          ]
        })
      )
    )
    expect(transport.requests).toHaveLength(7)
    const forkStep2 = recordOf(transport.requests[6]?.body)
    expect(forkStep2.thinking).toBeUndefined()
    expect(recordsOf(forkStep2.messages)[1]).toEqual({
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Paris" } }]
    })

    await collect(
      provider.stream(
        baseRequest({
          reasoningEffort: "medium",
          tools: forkTools,
          messages: [
            { role: ROLE.user, content: "Weather in Paris?" },
            parentAssistant,
            { role: ROLE.tool, tool_call_id: "toolu_1", content: "18C" },
            {
              role: ROLE.assistant,
              content: "Summary saved.",
              tool_calls: null,
              provider_state: {
                [API]: {
                  thinking_blocks: [
                    { type: "thinking", thinking: "Fresh", signature: "sig_fork_new" }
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
            { role: ROLE.user, content: "Thanks" }
          ]
        })
      )
    )
    expect(transport.requests).toHaveLength(8)
    const forkTurn2 = recordOf(transport.requests[7]?.body)
    expect(forkTurn2.thinking).toEqual({ type: "adaptive" })
    expect(recordsOf(forkTurn2.messages)[1]).toEqual({
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Paris" } }]
    })
    expect(recordsOf(forkTurn2.messages)[3]).toEqual({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Fresh", signature: "sig_fork_new" },
        { type: "text", text: "Summary saved." }
      ]
    })

    await collect(
      provider.stream(
        baseRequest({
          reasoningEffort: "medium",
          messages: [
            { role: ROLE.user, content: "Weather in Paris?" },
            parentAssistant,
            { role: ROLE.tool, tool_call_id: "toolu_1", content: "18C" }
          ]
        })
      )
    )
    expect(transport.requests).toHaveLength(9)
    expect(recordsOf(recordOf(transport.requests[8]?.body).messages)[1]).toEqual({
      role: "assistant",
      content: [
        { type: "thinking", thinking: "Parent", signature: "sig_parent" },
        { type: "tool_use", id: "toolu_1", name: "weather", input: { city: "Paris" } }
      ]
    })
  })

  it("does not retry recovery after output was emitted or when the request is aborted", async () => {
    const streamErrorAfterText = () =>
      sseResponse([
        {
          type: "message_start",
          message: { model: "claude-sonnet-5-5", usage: { input_tokens: 10 } }
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "Partial" } },
        {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "Invalid `signature` in `thinking` block."
          }
        }
      ])
    const controller = new AbortController()
    const abortedSignatureError = () => {
      controller.abort()
      return badRequest("Invalid `signature` in `thinking` block.")
    }
    const transport = scriptedFetch([streamErrorAfterText, abortedSignatureError])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const requestWithThinking = baseRequest({
      messages: [
        { role: ROLE.user, content: "Hi" },
        {
          role: ROLE.assistant,
          content: "Hello",
          tool_calls: null,
          provider_state: {
            [API]: {
              thinking_blocks: [{ type: "thinking", thinking: "Old", signature: "sig_once" }]
            }
          },
          origin: {
            provider: "anthropic",
            api: API,
            model: "claude-sonnet-5-5",
            requested_model: "claude-sonnet-5-5"
          }
        },
        { role: ROLE.user, content: "Next" }
      ]
    })

    await expect(collect(provider.stream(requestWithThinking))).rejects.toThrow("signature")
    expect(transport.requests).toHaveLength(1)

    await expect(
      collect(provider.stream({ ...requestWithThinking, signal: controller.signal }))
    ).rejects.toThrow("aborted")
    expect(transport.requests).toHaveLength(2)
  })

  it("recovers and remembers when fast mode or 1h cache ttl is rejected", async () => {
    const transport = scriptedFetch([
      () =>
        badRequest("Unexpected value(s) `fast-mode-2026-02-01` for the `anthropic-beta` header"),
      () => badRequest("cache_control.ttl: Extra inputs are not permitted"),
      () => okSse("Recovered."),
      () => okSse("Second.")
    ])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const request = baseRequest({
      model: "claude-opus-4-6",
      serviceTier: SERVICE_TIER.fast,
      cacheTtl: CACHE_TTL.long
    })
    const first = await collect(provider.stream(request))
    expect(completionOf(first).message.content).toBe("Recovered.")
    expect(transport.requests).toHaveLength(3)

    const thirdBody = recordOf(transport.requests[2]?.body)
    expect(thirdBody.speed).toBeUndefined()
    expect(transport.requests[2]?.headers["anthropic-beta"] ?? "").not.toContain(
      "fast-mode-2026-02-01"
    )
    expect(recordsOf(thirdBody.system)[0]?.cache_control).toEqual({ type: "ephemeral" })

    const second = await collect(provider.stream(request))
    expect(completionOf(second).message.content).toBe("Second.")
    expect(transport.requests).toHaveLength(4)
    expect(recordOf(transport.requests[3]?.body).speed).toBeUndefined()
    expect(recordsOf(recordOf(transport.requests[3]?.body).system)[0]?.cache_control).toEqual({
      type: "ephemeral"
    })
  })

  it("recovers and remembers a 1h cache ttl rejection when only message breakpoints carry it", async () => {
    const transport = scriptedFetch([
      () => badRequest("cache_control.ttl: Extra inputs are not permitted"),
      () => okSse("Recovered."),
      () => okSse("Second.")
    ])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })
    const request = baseRequest({
      tools: [],
      cacheTtl: CACHE_TTL.long,
      messages: [
        { role: ROLE.developer, content: "Static rules" },
        { role: ROLE.user, content: "Hi" }
      ]
    })
    const messagesWith = (cacheControl: Readonly<Record<string, string>>) => [
      {
        role: "user",
        content: [
          { type: "text", text: "Static rules", cache_control: cacheControl },
          { type: "text", text: "Hi", cache_control: cacheControl }
        ]
      }
    ]

    const first = await collect(provider.stream(request))
    expect(completionOf(first).message.content).toBe("Recovered.")
    expect(transport.requests).toHaveLength(2)
    const firstBody = recordOf(transport.requests[0]?.body)
    expect(firstBody.system).toBeUndefined()
    expect(firstBody.tools).toBeUndefined()
    expect(firstBody.messages).toEqual(messagesWith({ type: "ephemeral", ttl: "1h" }))
    expect(recordOf(transport.requests[1]?.body).messages).toEqual(
      messagesWith({ type: "ephemeral" })
    )

    const second = await collect(provider.stream(request))
    expect(completionOf(second).message.content).toBe("Second.")
    expect(transport.requests).toHaveLength(3)
    expect(recordOf(transport.requests[2]?.body).messages).toEqual(
      messagesWith({ type: "ephemeral" })
    )
  })

  it("falls back to standard for a single request on 529 fast-mode overload without poisoning future turns", async () => {
    const overloaded = () =>
      new Response(
        JSON.stringify({
          type: "error",
          error: { type: "overloaded_error", message: "Overloaded" }
        }),
        { status: 529, headers: { "content-type": "application/json" } }
      )
    const transport = scriptedFetch([overloaded, () => okSse("Standard."), () => okSse("Fast.")])
    const provider = makeAnthropicMessagesProvider({
      auth: { headers: async () => ({ "x-api-key": "sk-ant-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })
    const request = baseRequest({
      model: "claude-opus-5-5",
      serviceTier: SERVICE_TIER.fast
    })

    const first = await collect(provider.stream(request))
    expect(completionOf(first).message.content).toBe("Standard.")
    expect(recordOf(transport.requests[0]?.body).speed).toBe("fast")
    expect(recordOf(transport.requests[1]?.body).speed).toBeUndefined()

    const second = await collect(provider.stream(request))
    expect(completionOf(second).message.content).toBe("Fast.")
    expect(recordOf(transport.requests[2]?.body).speed).toBe("fast")
  })
})
