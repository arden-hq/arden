import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest } from "../src/contracts/index.js"
import { ToolChoice } from "../src/contracts/index.js"
import { API, makeAnthropicMessagesProvider } from "../src/providers/anthropic-messages/provider.js"
import { collect, completionOf, recordOf, scriptedFetch, sseResponse } from "./kit.js"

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
    const sentMessages = sentBody.messages as ReadonlyArray<Readonly<Record<string, unknown>>>
    expect(sentMessages[1]).toEqual({
      role: "assistant",
      content: [{ type: "text", text: "Hello" }]
    })
  })
})
