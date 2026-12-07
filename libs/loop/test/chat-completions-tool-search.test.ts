import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import type { AssistantMessage } from "../src/contracts/index.js"
import { makeToolSearch } from "../src/tools/search.js"
import { collect, completionOf, defined, recordOf, sseResponse } from "./kit.js"
import {
  GEMMA,
  SHELL_LOADED,
  answered,
  call,
  llamaChunk,
  llamaUsage,
  mail,
  provider,
  request,
  searchChunk,
  searchRequest,
  searchTool,
  shell,
  weather,
  wire
} from "./chat-completions-kit.js"

describe("Chat Completions client tool search", () => {
  it("declares the search, the core tools and nothing deferred until the history loads it", async () => {
    const { provider: cc, transport } = provider([answered("Ok."), answered("Ok.")])
    await collect(cc.stream(searchRequest()))
    await collect(cc.stream(request({ tools: [weather], deferredTools: [] })))
    expect(transport.requests.map((sent) => recordOf(sent.body).tools)).toEqual([
      [wire(weather), searchTool],
      [wire(weather)]
    ])
  })

  it("answers a search call itself and hands the loop a provider call that continues the run", async () => {
    const { provider: cc } = provider([
      () =>
        sseResponse([
          llamaChunk({ role: ROLE.assistant, content: null }),
          searchChunk("srch", '{"query":'),
          llamaChunk({ tool_calls: [{ index: 0, function: { arguments: '"shell"}' } }] }),
          llamaChunk({}, "tool_calls"),
          llamaUsage,
          "[DONE]"
        ])
    ])

    const items = await collect(cc.stream(searchRequest()))

    expect(items).toEqual([
      {
        _tag: "ProviderToolCall",
        call: {
          id: "srch",
          name: "tool_search",
          arguments: {},
          result: "",
          done: false,
          loaded_tool_names: [],
          source_refs: []
        }
      },
      {
        _tag: "Completed",
        continuation: true,
        message: {
          role: ROLE.assistant,
          content: null,
          tool_calls: null,
          reasoning_content: null,
          output_parts: [{ type: "tool_call", tool_call_id: "srch", execution: "provider" }],
          provider_tool_calls: [
            {
              id: "srch",
              name: "tool_search",
              arguments: { query: "shell" },
              result: SHELL_LOADED,
              done: true,
              loaded_tool_names: ["shell_run"],
              loaded_tool_declarations: [shell],
              source_refs: []
            }
          ],
          origin: {
            provider: "llama.cpp",
            api: "chat-completions",
            model: GEMMA,
            requested_model: GEMMA
          }
        },
        finish_reason: "stop",
        usage: {
          prompt_tokens: 5,
          completion_tokens: 199,
          cache_read_tokens: 71,
          cache_write_tokens: 0
        },
        model: GEMMA
      }
    ])
  })

  it("keeps an ordinary call in the same response a runtime call, in the order the model wrote them", async () => {
    const { provider: cc } = provider([
      () =>
        sseResponse([
          llamaChunk({ content: "Both." }),
          llamaChunk({
            tool_calls: [
              { index: 0, id: "w1", function: { name: "weather", arguments: '{"city":"Paris"}' } }
            ]
          }),
          searchChunk("s1", '{"query":"mail","limit":1}', 1),
          llamaChunk({}, "tool_calls"),
          "[DONE]"
        ])
    ])

    const items = await collect(cc.stream(searchRequest()))

    expect(items.map((item) => item._tag)).toEqual([
      "TextDelta",
      "ToolCallDelta",
      "ProviderToolCall",
      "ToolCallDelta",
      "Completed"
    ])
    const completed = completionOf(items)
    expect(completed).toMatchObject({ continuation: true, finish_reason: "tool_calls" })
    expect(completed.message).toEqual({
      role: ROLE.assistant,
      content: "Both.",
      tool_calls: [call("w1")],
      reasoning_content: null,
      output_parts: [
        { type: "text", text: "Both." },
        { type: "tool_call", tool_call_id: "w1", execution: "runtime" },
        { type: "tool_call", tool_call_id: "s1", execution: "provider" }
      ],
      provider_tool_calls: [
        {
          id: "s1",
          name: "tool_search",
          arguments: { query: "mail", limit: 1 },
          result: "Loaded 1 tool; call it directly now:\n- mail_send: Send an email.",
          done: true,
          loaded_tool_names: ["mail_send"],
          loaded_tool_declarations: [mail],
          source_refs: []
        }
      ],
      origin: {
        provider: "llama.cpp",
        api: "chat-completions",
        model: GEMMA,
        requested_model: GEMMA
      }
    })
  })

  it("answers malformed search arguments with a correction instead of failing the run", async () => {
    const { provider: cc } = provider([
      () =>
        sseResponse([searchChunk("bad1", "shell please"), llamaChunk({}, "tool_calls"), "[DONE]"]),
      () =>
        sseResponse([searchChunk("bad2", '{"q":"shell"}'), llamaChunk({}, "tool_calls"), "[DONE]"])
    ])
    const calls = [
      completionOf(await collect(cc.stream(searchRequest()))),
      completionOf(await collect(cc.stream(searchRequest())))
    ].map((completed) => completed.message.provider_tool_calls)

    expect(calls).toEqual([
      [
        {
          id: "bad1",
          name: "tool_search",
          arguments: {},
          result: expect.stringMatching(/\S/),
          done: true,
          loaded_tool_names: [],
          source_refs: []
        }
      ],
      [
        {
          id: "bad2",
          name: "tool_search",
          arguments: { q: "shell" },
          result: expect.stringMatching(/\S/),
          done: true,
          loaded_tool_names: [],
          source_refs: []
        }
      ]
    ])
  })

  it("keeps body.tools static and returns TypeScript signatures in conversation toolDiscovery mode", async () => {
    const richMail = {
      ...mail,
      parameters: {
        type: "object",
        properties: {
          to: { type: "string" },
          subject: { type: "string" }
        },
        required: ["to"]
      }
    }
    const codeModeTool = {
      name: "code_mode",
      description: "Run JavaScript code.",
      parameters: { type: "object", properties: { code: { type: "string" } } }
    }
    const conversationSearch = makeToolSearch({
      catalog: [
        {
          declaration: shell,
          meta: { name: shell.name, deferred: true, group: shell.group }
        },
        {
          declaration: richMail,
          meta: {
            name: richMail.name,
            deferred: true,
            group: richMail.group,
            input_sources: [{ input: "to", tools: ["shell_run"] }]
          }
        }
      ],
      loaded: new Set(),
      visibleNames: new Set([weather.name, codeModeTool.name])
    })
    const conversationSearchTool = {
      type: "function",
      function: {
        name: "tool_search",
        description: conversationSearch.description,
        parameters: conversationSearch.parameters
      }
    }

    const { provider: cc, transport } = provider(
      [
        () =>
          sseResponse([
            searchChunk("s_conv", '{"query":"select:mail_send"}'),
            llamaChunk({}, "tool_calls"),
            "[DONE]"
          ]),
        answered("Done.")
      ],
      {
        compat: {
          toolDiscovery: "conversation",
          toolDiscoveryRunner: "code_mode"
        }
      }
    )

    const turn1 = completionOf(
      await collect(
        cc.stream(
          searchRequest({
            tools: [weather, codeModeTool],
            deferredTools: [shell, richMail],
            toolSearch: conversationSearch
          })
        )
      )
    )

    expect(turn1.message.provider_tool_calls).toEqual([
      {
        id: "s_conv",
        name: "tool_search",
        arguments: { query: "select:mail_send" },
        result: [
          "Loaded 2 tools; call them via code_mode:",
          "- `mail_send(args: { to: string; subject?: string }): Promise<unknown>`: Send an email.",
          "Where required inputs come from:",
          "- to: from shell_run.",
          "- `shell_run(args?: { command?: string }): Promise<unknown>`: Run a shell command and return its output."
        ].join("\n"),
        done: true,
        loaded_tool_names: ["mail_send", "shell_run"],
        loaded_tool_declarations: [
          {
            ...richMail,
            description: "Send an email.\n\nWhere required inputs come from:\n- to: from shell_run."
          },
          shell
        ],
        source_refs: []
      }
    ])

    const stored: AssistantMessage = {
      role: ROLE.assistant,
      content: "",
      provider_tool_calls: defined(turn1.message.provider_tool_calls ?? undefined, "search calls"),
      output_parts: defined(turn1.message.output_parts ?? undefined, "output parts"),
      origin: defined(turn1.message.origin, "origin")
    }

    await collect(
      cc.stream(
        searchRequest({
          tools: [weather, codeModeTool],
          deferredTools: [shell, richMail],
          toolSearch: conversationSearch,
          messages: [
            { role: ROLE.user, content: "Email Bo." },
            { role: ROLE.developer, content: "Preloaded.", loaded_tools: ["shell_run"] },
            stored
          ]
        })
      )
    )

    expect(transport.requests.map((sent) => recordOf(sent.body).tools)).toEqual([
      [wire(weather), wire(codeModeTool), conversationSearchTool],
      [wire(weather), wire(codeModeTool), conversationSearchTool]
    ])
    const turn2Messages = recordOf(transport.requests[1]?.body).messages as ReadonlyArray<{
      role: string
      content: string
    }>
    expect(
      turn2Messages.some((m) =>
        m.content.includes("`shell_run(args?: { command?: string }): Promise<unknown>`")
      )
    ).toBe(true)
  })

  it("declares direct_only deferred tools in body.tools in conversation mode and re-emits signatures on select", async () => {
    const codeModeTool = {
      name: "code_mode",
      description: "Run JavaScript code.",
      parameters: { type: "object", properties: { code: { type: "string" } } }
    }
    const directOnlyTool = {
      name: "script_save",
      description: "Save a reusable script.",
      parameters: {
        type: "object",
        properties: { slug: { type: "string" } },
        required: ["slug"]
      },
      direct_only: true
    }
    const search = makeToolSearch({
      catalog: [
        { declaration: shell, meta: { name: shell.name, deferred: true, group: "system" } },
        {
          declaration: directOnlyTool,
          meta: { name: directOnlyTool.name, deferred: true, direct_only: true, group: "scripts" }
        }
      ],
      loaded: new Set(["shell_run"]),
      visibleNames: new Set([weather.name, codeModeTool.name])
    })
    const { provider: cc, transport } = provider(
      [
        () =>
          sseResponse([
            searchChunk("s_mix", '{"query":"select:shell_run,script_save"}'),
            llamaChunk({}, "tool_calls"),
            "[DONE]"
          ]),
        answered("Done.")
      ],
      { compat: { toolDiscovery: "conversation", toolDiscoveryRunner: "code_mode" } }
    )

    const turn1 = completionOf(
      await collect(
        cc.stream(
          searchRequest({
            tools: [weather, codeModeTool],
            deferredTools: [shell, directOnlyTool],
            toolSearch: search
          })
        )
      )
    )
    expect(turn1.message.provider_tool_calls?.[0]?.result).toContain(
      "`shell_run(args?: { command?: string }): Promise<unknown>`"
    )
    expect(turn1.message.provider_tool_calls?.[0]?.result).toContain("call it directly now")
    expect(turn1.message.provider_tool_calls?.[0]?.result).toContain("- script_save:")

    const stored: AssistantMessage = {
      role: ROLE.assistant,
      content: "",
      provider_tool_calls: defined(turn1.message.provider_tool_calls ?? undefined, "search calls"),
      output_parts: defined(turn1.message.output_parts ?? undefined, "output parts"),
      origin: defined(turn1.message.origin, "origin")
    }
    await collect(
      cc.stream(
        searchRequest({
          tools: [weather, codeModeTool],
          deferredTools: [shell, directOnlyTool],
          toolSearch: search,
          messages: [{ role: ROLE.user, content: "Save script." }, stored]
        })
      )
    )
    const turn2ToolNames = (
      recordOf(transport.requests[1]?.body).tools as ReadonlyArray<{ function: { name: string } }>
    ).map((t) => t.function.name)
    expect(turn2ToolNames).toEqual(["weather", "code_mode", "tool_search", "script_save"])
  })

  it("falls back to mutate_tools when toolDiscoveryRunner is absent from request.tools", async () => {
    const { provider: cc, transport } = provider(
      [
        () =>
          sseResponse([
            searchChunk("s_fb", '{"query":"shell"}'),
            llamaChunk({}, "tool_calls"),
            "[DONE]"
          ]),
        answered("Done.")
      ],
      {
        compat: {
          toolDiscovery: "conversation",
          toolDiscoveryRunner: "code_mode"
        }
      }
    )

    const turn1 = completionOf(await collect(cc.stream(searchRequest())))
    expect(turn1.message.provider_tool_calls?.[0]?.result).toBe(SHELL_LOADED)

    const stored: AssistantMessage = {
      role: ROLE.assistant,
      content: "",
      provider_tool_calls: defined(turn1.message.provider_tool_calls ?? undefined, "search calls"),
      output_parts: defined(turn1.message.output_parts ?? undefined, "output parts"),
      origin: defined(turn1.message.origin, "origin")
    }
    await collect(
      cc.stream(searchRequest({ messages: [{ role: ROLE.user, content: "List." }, stored] }))
    )

    expect(transport.requests.map((sent) => recordOf(sent.body).tools)).toEqual([
      [wire(weather), searchTool],
      [wire(weather), searchTool, wire(shell)]
    ])
  })
})
