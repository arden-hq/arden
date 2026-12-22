import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type {
  ModelProvider,
  ModelProviderRequest,
  ToolDeclaration
} from "../src/contracts/index.js"
import { decodeMessage } from "../src/index.js"
import { makeAnthropicMessagesProvider } from "../src/providers/anthropic-messages/provider.js"
import { makeChatCompletionsProvider } from "../src/providers/chat-completions/provider.js"
import { makeGoogleGeminiProvider } from "../src/providers/google-gemini/provider.js"
import { makeGoogleInteractionsProvider } from "../src/providers/google-interactions/provider.js"
import { projectToolHistory } from "../src/providers/kit/index.js"
import { makeOpenAiResponsesProvider } from "../src/providers/openai-responses/provider.js"
import { renderInteraction } from "../src/agent/history.js"
import { llamaChunk, llamaUsage } from "./chat-completions-kit.js"
import { collect, completionOf, recordOf, scriptedFetch, sseResponse } from "./kit.js"

const MAIL: ToolDeclaration = {
  name: "mail_send",
  description: "Send an email.",
  parameters: { type: "object", properties: { to: { type: "string" } } }
}
const TOOLS: ReadonlyArray<ToolDeclaration> = [
  {
    name: "code_mode",
    description: "Run a short TypeScript program.",
    parameters: { type: "object", properties: { code: { type: "string" } } }
  },
  MAIL
]
const SEARCH_RESULT = "Loaded 1 tool; call it directly now:\n- mail_send: Send an email."
const REPLAY = `Looked up tools: "send email"\n${SEARCH_RESULT}`

interface Route {
  readonly provider: string
  readonly api: string
  readonly model: string
}

const storedHistory = (route: Route, searchState: unknown, mailState: unknown): unknown => {
  const origin = { ...route, requested_model: route.model }
  return [
    { role: ROLE.system, content: "Be concise." },
    { role: ROLE.user, content: "Email Alice." },
    {
      role: ROLE.developer,
      message_id: "tool-catalog-1",
      content: "Deferred tools by group (load with tool_search before calling):\n- mail: mail_send",
      deferred_catalog: true,
      deferred_catalog_names: ["mail_send"]
    },
    {
      role: ROLE.developer,
      message_id: "tool-load-1",
      content: "Tools loaded for this conversation: mail_send.",
      loaded_tools: ["mail_send"],
      loaded_tool_declarations: [MAIL]
    },
    {
      role: ROLE.assistant,
      content: "",
      provider_tool_calls: [
        {
          id: "search-1",
          name: "tool_search",
          arguments: { query: "send email" },
          result: SEARCH_RESULT,
          done: true,
          loaded_tool_names: ["mail_send"],
          loaded_tool_declarations: [MAIL],
          source_refs: []
        }
      ],
      output_parts: [{ type: "tool_call", tool_call_id: "search-1", execution: "provider" }],
      ...(searchState === undefined ? {} : { provider_state: searchState }),
      origin
    },
    {
      role: ROLE.assistant,
      content: "",
      tool_calls: [
        {
          id: "call-1",
          type: "function",
          function: { name: "mail_send", arguments: '{"to":"alice@example.com"}' }
        }
      ],
      ...(mailState === undefined ? {} : { provider_state: mailState }),
      origin
    },
    { role: ROLE.tool, tool_call_id: "call-1", content: "Sent." },
    { role: ROLE.user, content: "Thanks." }
  ]
}

const decoded = (stored: unknown): ModelProviderRequest["messages"] => {
  if (!Array.isArray(stored)) throw new Error("expected stored messages")
  return stored.map(decodeMessage)
}

const auth = { headers: async () => ({ authorization: "Bearer test" }) }

interface Wire {
  readonly route: Route
  readonly provider: (fetch: typeof globalThis.fetch) => ModelProvider
  readonly answer: () => Response
  readonly searchState?: unknown
  readonly mailState?: unknown
}

const WIRES: ReadonlyArray<Wire> = [
  {
    route: { provider: "anthropic", api: "anthropic-messages", model: "claude-sonnet-5-5" },
    provider: (fetch) => makeAnthropicMessagesProvider({ auth, fetch, maxAttempts: 1 }),
    answer: () =>
      sseResponse([
        {
          type: "message_start",
          message: { model: "claude-sonnet-5-5", usage: { input_tokens: 10 } }
        },
        { type: "content_block_start", index: 0, content_block: { type: "text", text: "Ok." } },
        { type: "content_block_stop", index: 0 },
        { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
        { type: "message_stop" }
      ]),
    searchState: {
      "anthropic-messages": {
        thinking_blocks: [{ type: "thinking", thinking: "Find a mail tool.", signature: "sig-1" }]
      }
    }
  },
  {
    route: { provider: "openai", api: "openai-responses", model: "gpt-5.4" },
    provider: (fetch) => makeOpenAiResponsesProvider({ auth, fetch }),
    answer: () =>
      sseResponse([
        {
          type: "response.completed",
          response: {
            id: "resp-1",
            output: [
              {
                id: "msg-1",
                type: "message",
                role: ROLE.assistant,
                content: [{ type: "output_text", text: "Ok." }],
                status: "completed"
              }
            ]
          }
        }
      ]),
    searchState: {
      "openai-responses": [
        {
          type: "tool_search_call",
          id: "tsc-1",
          call_id: "search-1",
          execution: "client",
          arguments: { query: "send email" },
          status: "completed"
        },
        {
          type: "tool_search_output",
          call_id: "search-1",
          execution: "client",
          status: "completed",
          tools: [{ type: "namespace", name: "arden_mail", description: "Mail.", tools: [] }]
        }
      ]
    },
    mailState: {
      "openai-responses": [
        {
          type: "function_call",
          id: "fc-1",
          call_id: "call-1",
          name: "mail_send",
          namespace: "arden_mail",
          arguments: '{"to":"alice@example.com"}',
          status: "completed"
        }
      ]
    }
  },
  {
    route: {
      provider: "llama.cpp",
      api: "chat-completions",
      model: "ggml-org/gemma-4-E2B-it-GGUF:Q8_0"
    },
    provider: (fetch) =>
      makeChatCompletionsProvider({ providerId: "llama.cpp", baseUrl: "http://llama/v1", fetch }),
    answer: () =>
      sseResponse([llamaChunk({ content: "Ok." }), llamaChunk({}, "stop"), llamaUsage, "[DONE]"])
  },
  {
    route: { provider: "gemini", api: "google-gemini", model: "gemini-2.5-pro" },
    provider: (fetch) => makeGoogleGeminiProvider({ auth, fetch, maxAttempts: 1 }),
    answer: () =>
      sseResponse([
        {
          modelVersion: "gemini-2.5-pro",
          candidates: [
            { content: { role: "model", parts: [{ text: "Ok." }] }, finishReason: "STOP" }
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 2 }
        }
      ]),
    searchState: {
      "google-gemini": {
        parts: [
          {
            functionCall: { id: "search-1", name: "tool_search", args: { query: "send email" } },
            thoughtSignature: "tsig-1"
          }
        ]
      }
    }
  },
  {
    route: { provider: "gemini", api: "google-interactions", model: "gemini-4-neon" },
    provider: (fetch) => makeGoogleInteractionsProvider({ auth, fetch, maxAttempts: 1 }),
    answer: () =>
      sseResponse([
        {
          event_type: "interaction.created",
          interaction: { object: "interaction", model: "gemini-4-neon" }
        },
        { event_type: "step.start", index: 0, step: { type: "model_output" } },
        { event_type: "step.delta", index: 0, delta: { type: "text", text: "Ok." } },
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
    searchState: {
      "google-interactions": {
        steps: [
          { type: "thought", signature: "sig-1" },
          {
            type: "function_call",
            id: "search-1",
            name: "tool_search",
            arguments: { query: "send email" }
          }
        ]
      }
    }
  }
]

describe("pre-v3 tool_search history", () => {
  const search = {
    id: "old-search",
    type: "function",
    function: { name: "tool_search", arguments: '{"query":"calendar"}' }
  }
  const mail = {
    id: "old-mail",
    type: "function",
    function: { name: "mail_send", arguments: "{}" }
  }

  it("keeps each result with its own call when later turns reuse a search ID", () => {
    const messages = decoded([
      { role: ROLE.assistant, content: "", tool_calls: [search] },
      { role: ROLE.tool, tool_call_id: search.id, content: "Found Calendar." },
      { role: ROLE.assistant, content: "", tool_calls: [{ ...mail, id: search.id }] },
      { role: ROLE.tool, tool_call_id: search.id, content: "Sent." },
      { role: ROLE.assistant, content: "", tool_calls: [search, mail] }
    ])

    expect(projectToolHistory({ messages, nativeAsync: false })).toEqual([
      { role: ROLE.assistant, content: 'Looked up tools: "calendar"\nFound Calendar.' },
      ...messages.slice(2, 4),
      { role: ROLE.assistant, content: 'Looked up tools: "calendar"', tool_calls: [mail] }
    ])
  })

  it.each(WIRES)(
    "$route.api replays a stored tool search as plain text and declares no tool_search",
    async (wire) => {
      const transport = scriptedFetch([wire.answer])
      const items = await collect(
        wire.provider(transport.fetch).stream({
          model: wire.route.model,
          messages: decoded(storedHistory(wire.route, wire.searchState, wire.mailState)),
          renderInteraction,
          tools: TOOLS,
          toolChoice: "auto"
        })
      )

      expect(completionOf(items).message.content).toBe("Ok.")
      const sent = JSON.stringify(recordOf(transport.requests[0]?.body))
      expect({
        replayed: sent.includes(JSON.stringify(REPLAY).slice(1, -1)),
        toolSearch: sent.includes("tool_search"),
        loadedTools: sent.includes("Tools loaded for this conversation"),
        namespace: sent.includes("arden_mail")
      }).toEqual({ replayed: true, toolSearch: false, loadedTools: false, namespace: false })
    }
  )

  it.each(WIRES)(
    "$route.api preserves ordinary calls and results in a mixed legacy search turn",
    async (wire) => {
      const transport = scriptedFetch([wire.answer])
      const origin = { ...wire.route, requested_model: wire.route.model }
      const messages = decoded([
        { role: ROLE.user, content: "Find Alice." },
        {
          role: ROLE.assistant,
          content: [{ type: "text", text: "I checked the records." }],
          origin,
          provider_state: wire.searchState,
          provider_tool_calls: [
            { id: "old-web", name: "web_search", result: "Found a public listing." }
          ],
          tool_calls: [search, mail]
        },
        { role: ROLE.tool, tool_call_id: search.id, content: "Found Calendar tools." },
        { role: ROLE.tool, tool_call_id: mail.id, content: "Stored mail result." },
        { role: ROLE.user, content: "Continue." }
      ])
      await collect(
        wire.provider(transport.fetch).stream({
          model: wire.route.model,
          messages,
          renderInteraction,
          tools: TOOLS.slice(0, 1),
          toolChoice: "auto"
        })
      )
      const sent = JSON.stringify(recordOf(transport.requests[0]?.body))
      for (const text of [
        "I checked the records.",
        "Found a public listing.",
        "Found Calendar tools.",
        "Stored mail result.",
        "old-mail"
      ])
        expect(sent).toContain(text)
      expect(sent).not.toMatch(/tool_search|old-search/u)
    }
  )

  it.each(
    WIRES.filter((wire) =>
      ["openai-responses", "google-gemini", "google-interactions"].includes(wire.route.api)
    )
  )("$route.api projects a retired call found only in stored wire history", async (wire) => {
    const transport = scriptedFetch([wire.answer])
    await collect(
      wire.provider(transport.fetch).stream({
        model: wire.route.model,
        messages: decoded([
          { role: ROLE.user, content: "Check mail." },
          {
            role: ROLE.assistant,
            origin: { ...wire.route, requested_model: wire.route.model },
            provider_state: wire.searchState
          },
          { role: ROLE.user, content: "Continue." }
        ]),
        renderInteraction,
        tools: TOOLS.slice(0, 1),
        toolChoice: "auto"
      })
    )
    const sent = JSON.stringify(transport.requests[0]?.body)
    expect(sent).toContain(JSON.stringify('Looked up tools: "send email"').slice(1, -1))
    expect(sent).not.toMatch(/tool_search|tool_search_output|arden_mail/u)
  })

  it("drops catalog and loaded-tools records and folds the search into the assistant text at history ingress", () => {
    const route = { provider: "openai", api: "openai-responses", model: "gpt-5.4" }
    const origin = { ...route, requested_model: route.model }
    const searchState = { "openai-responses": [{ type: "tool_search_call" }] }
    const stored = decoded(storedHistory(route, searchState, undefined))
    const webSearch: unknown = {
      role: ROLE.assistant,
      content: "Found it.",
      provider_tool_calls: [
        {
          id: "ws-1",
          name: "web_search",
          arguments: { query: "alice" },
          result: "Searched for: alice",
          done: true,
          loaded_tool_names: [],
          source_refs: []
        }
      ],
      origin
    }

    expect(
      projectToolHistory({ messages: [...stored, decodeMessage(webSearch)], nativeAsync: false })
    ).toEqual([
      { role: ROLE.system, content: "Be concise." },
      { role: ROLE.user, content: "Email Alice." },
      {
        role: ROLE.assistant,
        content: REPLAY,
        output_parts: [],
        origin
      },
      {
        role: ROLE.assistant,
        content: "",
        tool_calls: [
          {
            id: "call-1",
            type: "function",
            function: { name: "mail_send", arguments: '{"to":"alice@example.com"}' }
          }
        ],
        origin
      },
      { role: ROLE.tool, tool_call_id: "call-1", content: "Sent." },
      { role: ROLE.user, content: "Thanks." },
      {
        role: ROLE.assistant,
        content: "Found it.",
        provider_tool_calls: [
          {
            id: "ws-1",
            name: "web_search",
            arguments: { query: "alice" },
            result: "Searched for: alice",
            done: true,
            source_refs: []
          }
        ],
        origin
      }
    ])
  })
})
