import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProviderRequest } from "../src/contracts/index.js"
import { ToolChoice, usageInputTokens } from "../src/contracts/index.js"
import {
  API,
  makeGoogleInteractionsProvider
} from "../src/providers/google-interactions/provider.js"
import { collect, completionOf, recordOf, recordsOf, scriptedFetch, sseResponse } from "./kit.js"

const baseRequest = (overrides: Partial<ModelProviderRequest> = {}): ModelProviderRequest => ({
  messages: [
    { role: ROLE.system, content: "Be concise." },
    { role: ROLE.user, content: "Weather in Paris?" }
  ],
  renderInteraction: () => "",
  model: "gemini-4-neon",
  tools: [
    {
      name: "weather",
      description: "Get weather",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] }
    }
  ],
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
          initial_input_tokens: 10,
          total_input_tokens: 10,
          total_cached_tokens: 0,
          total_output_tokens: 2,
          total_thought_tokens: 0
        }
      }
    }
  ])

describe("Google Interactions implicit caching", () => {
  it("replays delta-only SSE thought summaries verbatim, gates system_input off Argon, and filters non-model completed steps", async () => {
    const transport = scriptedFetch([
      () =>
        sseResponse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-neon" }
          },
          { event_type: "step.start", index: 0, step: { type: "thought" } },
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "thought_summary", content: { type: "text", text: "Checking weather." } }
          },
          {
            event_type: "step.delta",
            index: 0,
            delta: { type: "thought_signature", signature: "sig_sse_1" }
          },
          { event_type: "step.stop", index: 0 },
          { event_type: "step.start", index: 1, step: { type: "model_output" } },
          { event_type: "step.delta", index: 1, delta: { type: "text", text: "Sunny." } },
          { event_type: "step.stop", index: 1 },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "completed",
              model: "gemini-4-neon",
              usage: {
                total_input_tokens: 4_500,
                total_cached_tokens: 4_096,
                total_output_tokens: 5,
                total_thought_tokens: 20
              }
            }
          }
        ]),
      () =>
        sseResponse([
          {
            event_type: "interaction.created",
            interaction: { object: "interaction", model: "gemini-4-neon" }
          },
          {
            event_type: "interaction.completed",
            interaction: {
              status: "completed",
              model: "gemini-4-neon",
              usage: {
                initial_input_tokens: 12_000,
                total_input_tokens: 36_000,
                total_cached_tokens: 24_000,
                total_output_tokens: 80_000,
                total_thought_tokens: 5_000
              },
              steps: [
                { type: "user_input", content: [{ type: "text", text: "Echoed input" }] },
                { type: "system_input", content: [{ type: "text", text: "Echoed system" }] },
                {
                  type: "function_result",
                  call_id: "c1",
                  name: "weather",
                  result: [{ type: "text", text: "Echoed result" }]
                },
                {
                  type: "model_output",
                  content: [{ type: "text", text: "Long reply." }],
                  extra_marker: "verbatim"
                }
              ]
            }
          }
        ]),
      () => completedTextSse("gemini-4-argon", "Argon ok.")
    ])
    const provider = makeGoogleInteractionsProvider({
      auth: { headers: async () => ({ "x-goog-api-key": "AIza-test" }) },
      fetch: transport.fetch,
      maxAttempts: 1
    })

    const turn1 = completionOf(
      await collect(provider.stream(baseRequest({ model: "gemini-4-neon" })))
    )
    expect(turn1.message.provider_state).toEqual({
      [API]: {
        steps: [
          {
            type: "thought",
            signature: "sig_sse_1",
            summary: [{ type: "text", text: "Checking weather." }]
          },
          { type: "model_output", content: [{ type: "text", text: "Sunny." }] }
        ]
      }
    })

    const turn2 = completionOf(
      await collect(
        provider.stream(
          baseRequest({
            model: "gemini-4-neon",
            messages: [
              { role: ROLE.system, content: "Be concise." },
              { role: ROLE.user, content: "Weather in Paris?" },
              turn1.message,
              { role: ROLE.user, content: "Details?" }
            ]
          })
        )
      )
    )
    expect(recordsOf(recordOf(transport.requests[1]?.body).input)).toEqual([
      { type: "user_input", content: [{ type: "text", text: "Weather in Paris?" }] },
      {
        type: "thought",
        signature: "sig_sse_1",
        summary: [{ type: "text", text: "Checking weather." }]
      },
      { type: "model_output", content: [{ type: "text", text: "Sunny." }] },
      { type: "user_input", content: [{ type: "text", text: "Details?" }] }
    ])
    expect(turn2.usage).toEqual({
      prompt_tokens: 12_000,
      completion_tokens: 85_000,
      cache_read_tokens: 24_000,
      cache_write_tokens: 0,
      cost: undefined,
      initial_input_tokens: 12_000
    })
    expect(usageInputTokens(turn2.usage)).toBe(12_000)
    expect(turn2.message.provider_state).toEqual({
      [API]: {
        steps: [
          {
            type: "model_output",
            content: [{ type: "text", text: "Long reply." }],
            extra_marker: "verbatim"
          }
        ]
      }
    })

    const turn3 = completionOf(
      await collect(
        provider.stream(
          baseRequest({
            model: "gemini-4-argon",
            toolChoice: ToolChoice.NONE,
            messages: [
              { role: ROLE.system, content: "Be concise." },
              { role: ROLE.developer, content: "Standing rule." },
              { role: ROLE.user, content: "Hi" }
            ]
          })
        )
      )
    )
    expect(recordOf(recordOf(transport.requests[2]?.body).generation_config).tool_choice).toBe(
      "none"
    )
    expect(turn3.usage).toEqual({
      prompt_tokens: 10,
      completion_tokens: 2,
      cache_read_tokens: 0,
      cache_write_tokens: 0,
      cost: undefined
    })
    expect(recordsOf(recordOf(transport.requests[2]?.body).input)).toEqual([
      { type: "user_input", content: [{ type: "text", text: "Standing rule." }] },
      { type: "user_input", content: [{ type: "text", text: "Hi" }] }
    ])
  })
})
