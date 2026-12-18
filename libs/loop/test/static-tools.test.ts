import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { ModelProvider, ToolEntry, Toolset } from "../src/contracts/index.js"
import { makeAgent } from "../src/index.js"
import { makeAnthropicMessagesProvider } from "../src/providers/anthropic-messages/provider.js"
import { makeChatCompletionsProvider } from "../src/providers/chat-completions/provider.js"
import { makeGoogleGeminiProvider } from "../src/providers/google-gemini/provider.js"
import { makeGoogleInteractionsProvider } from "../src/providers/google-interactions/provider.js"
import { makeOpenAiResponsesProvider } from "../src/providers/openai-responses/provider.js"
import { llamaChunk, llamaUsage } from "./chat-completions-kit.js"
import { recordOf, scriptedFetch, scriptedProvider, sseResponse } from "./kit.js"

const entry = (name: string, description: string): ToolEntry => ({
  description,
  parameters: { type: "object", properties: { input: { type: "string" } } },
  meta: { name }
})

const ENTRIES: ReadonlyArray<ToolEntry> = [
  entry("code_mode", "Run a short TypeScript program against the tool library."),
  entry("weather", "Weather for one city."),
  entry("mail_send", "Send an email.")
]

const toolset = (ran: Array<string>): Toolset => ({
  entries: () => ENTRIES,
  execute: (request) => {
    ran.push(request.name)
    return { content: `${request.name} done`, preview: "done" }
  }
})

const auth = { headers: async () => ({ authorization: "Bearer test" }) }

interface Wire {
  readonly name: string
  readonly model: string
  readonly provider: (fetch: typeof globalThis.fetch) => ModelProvider
  readonly toolTurn: (id: string, name: string) => Response
  readonly textTurn: (text: string) => Response
  readonly tools: unknown
}

const ARGS = '{"input":"x"}'

const anthropicUsage = { usage: { input_tokens: 10 } }

const WIRES: ReadonlyArray<Wire> = [
  {
    name: "anthropic-messages",
    model: "claude-sonnet-5-5",
    provider: (fetch) => makeAnthropicMessagesProvider({ auth, fetch, maxAttempts: 1 }),
    toolTurn: (id, name) =>
      sseResponse([
        { type: "message_start", message: { model: "claude-sonnet-5-5", ...anthropicUsage } },
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "tool_use", id, name, input: {} }
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "input_json_delta", partial_json: ARGS }
        },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
        { type: "message_stop" }
      ]),
    textTurn: (text) =>
      sseResponse([
        { type: "message_start", message: { model: "claude-sonnet-5-5", ...anthropicUsage } },
        { type: "content_block_start", index: 0, content_block: { type: "text", text } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
        { type: "message_stop" }
      ]),
    tools: ENTRIES.map((tool, index) => ({
      name: tool.meta.name,
      description: tool.description,
      input_schema: tool.parameters,
      ...(index === ENTRIES.length - 1 ? { cache_control: { type: "ephemeral" } } : {})
    }))
  },
  {
    name: "openai-responses",
    model: "gpt-5.4",
    provider: (fetch) => makeOpenAiResponsesProvider({ auth, fetch }),
    toolTurn: (id, name) =>
      sseResponse([
        {
          type: "response.completed",
          response: {
            id: `resp-${id}`,
            output: [
              {
                type: "function_call",
                id: `fc-${id}`,
                call_id: id,
                name,
                arguments: ARGS,
                status: "completed"
              }
            ]
          }
        }
      ]),
    textTurn: (text) =>
      sseResponse([
        {
          type: "response.completed",
          response: {
            id: "resp-final",
            output: [
              {
                id: "msg-final",
                type: "message",
                role: ROLE.assistant,
                content: [{ type: "output_text", text }],
                status: "completed"
              }
            ]
          }
        }
      ]),
    tools: ENTRIES.map((tool) => ({
      type: "function",
      name: tool.meta.name,
      description: tool.description,
      parameters: tool.parameters,
      strict: false
    }))
  },
  {
    name: "chat-completions",
    model: "ggml-org/gemma-4-E2B-it-GGUF:Q8_0",
    provider: (fetch) =>
      makeChatCompletionsProvider({ providerId: "llama.cpp", baseUrl: "http://llama/v1", fetch }),
    toolTurn: (id, name) =>
      sseResponse([
        llamaChunk({
          tool_calls: [{ index: 0, id, type: "function", function: { name, arguments: ARGS } }]
        }),
        llamaChunk({}, "tool_calls"),
        llamaUsage,
        "[DONE]"
      ]),
    textTurn: (text) =>
      sseResponse([llamaChunk({ content: text }), llamaChunk({}, "stop"), llamaUsage, "[DONE]"]),
    tools: ENTRIES.map((tool) => ({
      type: "function",
      function: {
        name: tool.meta.name,
        description: tool.description,
        parameters: tool.parameters
      }
    }))
  },
  {
    name: "google-gemini",
    model: "gemini-2.5-pro",
    provider: (fetch) => makeGoogleGeminiProvider({ auth, fetch, maxAttempts: 1 }),
    toolTurn: (id, name) =>
      sseResponse([
        {
          modelVersion: "gemini-2.5-pro",
          candidates: [
            {
              content: {
                role: "model",
                parts: [{ functionCall: { id, name, args: { input: "x" } } }]
              },
              finishReason: "STOP"
            }
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }
        }
      ]),
    textTurn: (text) =>
      sseResponse([
        {
          modelVersion: "gemini-2.5-pro",
          candidates: [{ content: { role: "model", parts: [{ text }] }, finishReason: "STOP" }],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 }
        }
      ]),
    tools: [
      {
        functionDeclarations: ENTRIES.map((tool) => ({
          name: tool.meta.name,
          description: tool.description,
          parametersJsonSchema: tool.parameters
        }))
      }
    ]
  },
  {
    name: "google-interactions",
    model: "gemini-4-neon",
    provider: (fetch) => makeGoogleInteractionsProvider({ auth, fetch, maxAttempts: 1 }),
    toolTurn: (id, name) =>
      sseResponse([
        {
          event_type: "interaction.created",
          interaction: { object: "interaction", model: "gemini-4-neon" }
        },
        {
          event_type: "step.start",
          index: 0,
          step: { type: "function_call", id, name, arguments: {} }
        },
        { event_type: "step.delta", index: 0, delta: { type: "arguments_delta", arguments: ARGS } },
        { event_type: "step.stop", index: 0 },
        {
          event_type: "interaction.completed",
          interaction: {
            status: "requires_action",
            model: "gemini-4-neon",
            usage: { total_input_tokens: 10, total_output_tokens: 5 }
          }
        }
      ]),
    textTurn: (text) =>
      sseResponse([
        {
          event_type: "interaction.created",
          interaction: { object: "interaction", model: "gemini-4-neon" }
        },
        { event_type: "step.start", index: 0, step: { type: "model_output" } },
        { event_type: "step.delta", index: 0, delta: { type: "text", text } },
        { event_type: "step.stop", index: 0 },
        {
          event_type: "interaction.completed",
          interaction: {
            status: "completed",
            model: "gemini-4-neon",
            usage: { total_input_tokens: 10, total_output_tokens: 2 }
          }
        }
      ]),
    tools: ENTRIES.map((tool) => ({
      type: "function",
      name: tool.meta.name,
      description: tool.description,
      parameters: tool.parameters
    }))
  }
]

describe("static tools[]", () => {
  it("preserves a tool-choice refusal when recovering a checkpoint", async () => {
    const ran: string[] = []
    const model = scriptedProvider([
      [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: null,
            tool_calls: [
              { id: "blocked", type: "function", function: { name: "mail_send", arguments: ARGS } }
            ],
            reasoning_content: null
          },
          finish_reason: "tool_calls",
          usage: { completion_tokens: 1 },
          model: "test-model"
        }
      ]
    ])
    const result = await makeAgent(
      { model: "test-model", maxIterations: 1, toolChoice: "none" },
      { provider: model.shape, toolset: toolset(ran) }
    ).run([{ role: ROLE.user, content: "Finish." }])
    const incomplete = result.messages.filter((message) => message.role !== ROLE.tool)
    const resumed = await makeAgent(
      { model: "test-model", maxIterations: 1 },
      { provider: scriptedProvider([]).shape, toolset: toolset(ran) }
    ).run(incomplete)
    expect(ran).toEqual([])
    expect(resumed.messages.find((message) => message.role === ROLE.tool)).toMatchObject({
      tool_call_id: "blocked",
      content: "Tool 'mail_send' was not available in the step that requested it."
    })
  })

  it.each(WIRES)(
    "$name sends the same tools bytes on every step of a run with tool calls",
    async (wire) => {
      const transport = scriptedFetch([
        () => wire.toolTurn("call-1", "weather"),
        () => wire.toolTurn("call-2", "mail_send"),
        () => wire.toolTurn("call-3", "code_mode"),
        () => wire.textTurn("All done.")
      ])
      const ran: Array<string> = []
      const result = await makeAgent(
        { model: wire.model },
        { provider: wire.provider(transport.fetch), toolset: toolset(ran) }
      ).run([
        { role: ROLE.system, content: "Be concise." },
        { role: ROLE.user, content: "Check the weather, mail Alice, then run the script." }
      ])

      expect({ text: result.text, ran }).toEqual({
        text: "All done.",
        ran: ["weather", "mail_send", "code_mode"]
      })
      const sent = transport.requests.map((request) => JSON.stringify(recordOf(request.body).tools))
      expect(sent).toEqual(Array.from({ length: 4 }, () => JSON.stringify(wire.tools)))
    }
  )

  it("refuses a call to an undeclared tool and lists every declared name, sorted", async () => {
    const names = Array.from({ length: 23 }, (_, index) => `tool_${String(index).padStart(2, "0")}`)
    const entries = [...names.map((name) => entry(name, name)), entry("code_mode", "Run code.")]
    const model = scriptedProvider([
      [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: null,
            tool_calls: [
              {
                id: "call-1",
                type: "function",
                function: { name: "lookup_tools", arguments: "{}" }
              }
            ],
            reasoning_content: null
          },
          finish_reason: "tool_calls",
          usage: { completion_tokens: 1 },
          model: "test-model"
        }
      ],
      [
        {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: "Ok.",
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { completion_tokens: 1 },
          model: "test-model"
        }
      ]
    ])
    const result = await makeAgent(
      { model: "test-model" },
      {
        provider: model.shape,
        toolset: { entries: () => entries, execute: () => ({ content: "", preview: "" }) }
      }
    ).run([{ role: ROLE.user, content: "Mail Alice." }])

    expect(result.messages.find((message) => message.role === ROLE.tool)?.content).toBe(
      `Tool 'lookup_tools' is not available in this step: it is not in the current tool list. Use one of: ${["code_mode", ...names].join(", ")}.`
    )
    expect(model.requests.map((request) => request.tools.map((tool) => tool.name))).toEqual([
      entries.map((tool) => tool.meta.name),
      entries.map((tool) => tool.meta.name)
    ])
  })
})
