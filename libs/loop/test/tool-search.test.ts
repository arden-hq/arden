import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import {
  CANONICAL_HISTORY_RESULT,
  MODEL_PROVIDER_PROTOCOL,
  type ChatMessage,
  type ModelProvider,
  type ModelProviderRequest,
  type ToolDeclaration,
  type ToolMeta
} from "../src/contracts/index.js"
import { carryLoadedTools, deferredCatalogRecord } from "../src/agent/history.js"
import { makeAgent, searchToolCatalog, type ToolSearchCatalogEntry } from "../src/index.js"
import { answerToolSearch } from "../src/providers/kit/index.js"
import { formatDeferredCatalog, makeToolSearch } from "../src/tools/search.js"

const doc = (
  name: string,
  description: string,
  options: {
    readonly group?: string
    readonly parameters?: ToolDeclaration["parameters"]
    readonly input_sources?: ToolMeta["input_sources"]
  } = {}
) => ({
  declaration: {
    name,
    description,
    parameters: options.parameters ?? { type: "object", properties: {} },
    ...(options.group === undefined ? {} : { group: options.group })
  },
  meta: {
    name,
    deferred: true,
    ...(options.group === undefined ? {} : { group: options.group }),
    ...(options.input_sources === undefined ? {} : { input_sources: options.input_sources })
  }
})

describe("tool search ranking and tokenization", () => {
  it("ranks multi-word BM25 queries without dropping tools missing the rarest term", () => {
    const search = makeToolSearch({
      catalog: [
        doc("slack_send_message", "Send a message to a Slack channel.", { group: "slack" }),
        doc("slack_list_channels", "List available Slack channels.", { group: "slack" }),
        doc("push_notification", "Deliver a mobile push notification alert.", { group: "alerts" }),
        doc("mail_send", "Send an email message.", { group: "mail" })
      ],
      loaded: new Set()
    })

    const result = search.search({ query: "send slack notification message" })
    expect(result.matched[0]).toBe("slack_send_message")
    expect(result.matched).toContain("push_notification")
    expect(result.matched).toContain("mail_send")
  })

  it("supports +term mandatory keyword filtering while ranking by all query terms", () => {
    const search = makeToolSearch({
      catalog: [
        doc("slack_send", "Send a Slack message.", { group: "slack" }),
        doc("slack_list", "List Slack channels.", { group: "slack" }),
        doc("mail_send", "Send an email message.", { group: "mail" })
      ],
      loaded: new Set()
    })

    expect(search.search({ query: "+slack send" }).matched).toEqual(["slack_send", "slack_list"])
    expect(search.search({ query: "+slack +send" }).matched).toEqual(["slack_send"])
    expect(search.search({ query: "+nonexistent send" }).matched).toEqual([])
  })

  it("splits camelCase and PascalCase identifiers in tool names, schemas, and queries", () => {
    const search = makeToolSearch({
      catalog: [
        doc("mcp__linear__listPullRequests", "Fetch open PRs.", { group: "linear" }),
        doc("createIssue", "Open a tracked ticket.", { group: "linear" }),
        doc("HTMLParser", "Parse markup documents into nodes.", { group: "text" })
      ],
      loaded: new Set()
    })

    expect(search.search({ query: "list pull requests" }).matched).toEqual([
      "mcp__linear__listPullRequests"
    ])
    expect(search.search({ query: "listPullRequests" }).matched).toEqual([
      "mcp__linear__listPullRequests"
    ])
    expect(search.search({ query: "create issue" }).matched).toEqual(["createIssue"])
    expect(search.search({ query: "html parser" }).matched).toEqual(["HTMLParser"])
    expect(search.search({ query: "HTMLParser" }).matched).toEqual(["HTMLParser"])
  })

  it("matches exact lowercase tokens without suffix stemming", () => {
    const search = makeToolSearch({
      catalog: [
        doc("metrics_series", "Read time series status metrics.", { group: "metrics" }),
        doc("format_string", "Format a string value.", { group: "text" })
      ],
      loaded: new Set()
    })

    expect(search.search({ query: "series status" }).matched).toEqual(["metrics_series"])
    expect(search.search({ query: "string" }).matched).toEqual(["format_string"])
    expect(search.search({ query: "str" }).matched).toEqual([])
    expect(search.search({ query: "statu" }).matched).toEqual([])
  })

  it("reports already-loaded and visible tools on select: instead of saying no tools matched", () => {
    const search = makeToolSearch({
      catalog: [
        doc("shell_run", "Run a shell command.", { group: "system" }),
        doc("mail_send", "Send an email.", { group: "mail" })
      ],
      loaded: new Set(["shell_run"]),
      visibleNames: new Set(["weather"])
    })

    const alreadyOnly = search.search({ query: "select:weather,shell_run" })
    expect(alreadyOnly).toEqual({
      matched: [],
      tools: [],
      alreadyLoaded: ["weather", "shell_run"]
    })
    const answeredAlready = answerToolSearch(
      "srch_1",
      '{"query":"select:weather,shell_run"}',
      search
    )
    expect(answeredAlready.call.result).toBe(
      "Already available and callable directly: weather, shell_run."
    )
    expect(answeredAlready.call.loaded_tool_names).toEqual([])

    const mixed = search.search({ query: "select:weather,mail_send" })
    expect(mixed.matched).toEqual(["mail_send"])
    expect(mixed.alreadyLoaded).toEqual(["weather"])
    const answeredMixed = answerToolSearch("srch_2", '{"query":"select:weather,mail_send"}', search)
    expect(answeredMixed.call.result).toBe(
      [
        "Loaded 1 tool; call it directly now:",
        "- mail_send: Send an email.",
        "Already available and callable directly: weather."
      ].join("\n")
    )
    expect(answeredMixed.call.loaded_tool_names).toEqual(["mail_send"])
  })

  it("keeps ToolSearch.description static across catalog changes and formats typescript results with input hints", () => {
    const small = makeToolSearch({
      catalog: [
        doc("mail_send", "Send an email to a recipient.\nExtra detail.", {
          group: "mail",
          parameters: {
            type: "object",
            properties: {
              to: { type: "string" },
              subject: { type: "string" }
            },
            required: ["to"]
          },
          input_sources: [{ input: "to", tools: ["contacts_search"] }]
        }),
        doc("contacts_search", "Find email addresses.", {
          group: "mail",
          parameters: {
            type: "object",
            properties: { query: { type: "string" } },
            required: ["query"]
          }
        })
      ],
      loaded: new Set()
    })
    const different = makeToolSearch({
      catalog: [doc("mcp__github__createIssue", "Create a GitHub issue.", { group: "github" })],
      loaded: new Set()
    })

    expect(small.description).toBe(different.description)
    expect(small.description).not.toContain("Deferred tools by group:")
    expect(small.catalogListing).toBe("- mail: contacts_search, mail_send")
    expect(different.catalogListing).toBe("- github: mcp__github__createIssue")

    const tsAnswered = answerToolSearch("srch_ts", '{"query":"select:mail_send"}', small, {
      format: "typescript",
      runner: "code_mode"
    })
    expect(tsAnswered.call.result).toBe(
      [
        "Loaded 2 tools; call them via code_mode:",
        "- `mail_send(args: { to: string; subject?: string }): Promise<unknown>`: Send an email to a recipient.",
        "Where required inputs come from:",
        "- to: from contacts_search.",
        "- `contacts_search(args: { query: string }): Promise<unknown>`: Find email addresses."
      ].join("\n")
    )
    expect(tsAnswered.call.loaded_tool_names).toEqual(["mail_send", "contacts_search"])

    const hugeCatalog = Array.from({ length: 1_000 }, (_, i) => ({
      name: `very_long_deferred_tool_name_${String(i).padStart(4, "0")}`,
      group: `group_${i % 5}`
    }))
    expect(formatDeferredCatalog(hugeCatalog)).toBe(
      [
        "- group_0: 200 tools",
        "- group_1: 200 tools",
        "- group_2: 200 tools",
        "- group_3: 200 tools",
        "- group_4: 200 tools"
      ].join("\n")
    )

    const tiedOverflow = Array.from({ length: 200 }, (_, i) => ({
      name: `operation_${String(i).padStart(3, "0")}_some_long_name`,
      group: `group_${i % 5}`
    }))
    const tiedLines = formatDeferredCatalog(tiedOverflow).split("\n")
    expect(tiedLines.filter((line) => line.endsWith("40 tools"))).toEqual(["- group_0: 40 tools"])
    expect(tiedLines.filter((line) => line.includes("operation_"))).toHaveLength(4)

    const mixedCatalog = [
      { name: "email_read", group: "email" },
      { name: "email_send", group: "email" },
      { name: "vault_list", group: "vault" },
      ...Array.from({ length: 200 }, (_, i) => ({
        name: `mcp_github_operation_with_long_name_${String(i).padStart(4, "0")}`,
        group: "mcp_github"
      }))
    ]
    expect(formatDeferredCatalog(mixedCatalog)).toBe(
      ["- email: email_read, email_send", "- mcp_github: 200 tools", "- vault: vault_list"].join(
        "\n"
      )
    )
  })

  it("exports searchToolCatalog with BM25, +term, camelCase, select:, and limit clamping", () => {
    const entries: ReadonlyArray<ToolSearchCatalogEntry> = [
      {
        name: "slack_send_message",
        description: "Send a message to a Slack channel.",
        parameters: { type: "object", properties: { channel: { type: "string" } } },
        group: "slack"
      },
      {
        name: "slack_list_channels",
        description: "List available Slack channels.",
        parameters: { type: "object", properties: {} },
        group: "slack"
      },
      {
        name: "mcp__linear__listPullRequests",
        description: "Fetch open PRs.",
        parameters: {
          type: "object",
          properties: { repoSlug: { type: "string", description: "Target repository slug." } }
        },
        group: "mcp_linear"
      },
      {
        name: "mail_send",
        description: "Send an email message.",
        parameters: { type: "object", properties: { to: { type: "string" } } },
        group: "mail"
      }
    ]

    expect(searchToolCatalog(entries, "   ")).toEqual([])
    expect(searchToolCatalog(entries, "send slack message")[0]).toBe("slack_send_message")
    expect(searchToolCatalog(entries, "+slack send")).toEqual([
      "slack_send_message",
      "slack_list_channels"
    ])
    expect(searchToolCatalog(entries, "+slack +channel +send")).toEqual(["slack_send_message"])
    expect(searchToolCatalog(entries, "+missing send")).toEqual([])
    expect(searchToolCatalog(entries, "list pull requests")[0]).toBe(
      "mcp__linear__listPullRequests"
    )
    expect(searchToolCatalog(entries, "pull requests")).toEqual(["mcp__linear__listPullRequests"])
    expect(searchToolCatalog(entries, "repoSlug")).toEqual(["mcp__linear__listPullRequests"])
    expect(
      searchToolCatalog(entries, "select:mail_send,unknown_tool,slack_send_message,mail_send")
    ).toEqual(["mail_send", "slack_send_message"])
    expect(searchToolCatalog(entries, "select:mail_send,slack_send_message", 0)).toEqual([
      "mail_send"
    ])

    const many: ReadonlyArray<ToolSearchCatalogEntry> = Array.from({ length: 25 }, (_, i) => ({
      name: `tool_${String(i).padStart(2, "0")}`,
      description: "Perform batch work.",
      parameters: { type: "object", properties: {} },
      group: "batch"
    }))
    expect(searchToolCatalog(many, "batch")).toHaveLength(8)
    expect(searchToolCatalog(many, "batch", Number.NaN)).toHaveLength(8)
    expect(searchToolCatalog(many, "batch", 50)).toHaveLength(20)
    expect(searchToolCatalog(many, "batch", 3)).toHaveLength(3)
    expect(searchToolCatalog(many, "batch", -5)).toHaveLength(1)
  })
})

describe("deferred catalog announcements and compaction", () => {
  it("emits deferred_catalog once on start, keeps tool_search.description static on mid-run changes, and re-emits after compaction", async () => {
    const requests: ModelProviderRequest[] = []
    let turn = 0
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({
        hostedTools: [],
        structuredOutput: "none",
        toolSearch: "client"
      }),
      stream: async function* (request) {
        requests.push(request)
        turn += 1
        if (turn === 1) {
          yield {
            _tag: "Completed",
            model: request.model,
            finish_reason: "tool_calls",
            usage: { completion_tokens: 5 },
            message: {
              role: ROLE.assistant,
              content: null,
              reasoning_content: null,
              tool_calls: [
                {
                  id: "c1",
                  type: "function",
                  function: { name: "ping", arguments: "{}" }
                }
              ]
            }
          }
          return
        }
        if (turn === 2) {
          yield {
            _tag: "Completed",
            model: request.model,
            finish_reason: "tool_calls",
            usage: { completion_tokens: 5 },
            message: {
              role: ROLE.assistant,
              content: null,
              reasoning_content: null,
              tool_calls: [
                {
                  id: "c2",
                  type: "function",
                  function: { name: "ping", arguments: "{}" }
                }
              ]
            }
          }
          return
        }
        yield {
          _tag: "Completed",
          model: request.model,
          finish_reason: "stop",
          usage: { completion_tokens: 5 },
          message: {
            role: ROLE.assistant,
            content: "Done.",
            reasoning_content: null,
            tool_calls: null
          }
        }
      }
    }

    let stepEntries = [
      {
        description: "Ping",
        parameters: { type: "object", properties: {} },
        meta: { name: "ping" }
      },
      {
        description: "Send mail",
        parameters: { type: "object", properties: {} },
        meta: { name: "mail_send", deferred: true, group: "mail" }
      }
    ]
    let compacted = false

    const agent = makeAgent(
      {
        model: "test-model",
        prepareCanonicalHistory: [
          (context) => {
            if (context.step === 2 && !compacted) {
              compacted = true
              return {
                kind: CANONICAL_HISTORY_RESULT.replace,
                messages: [{ role: ROLE.user, content: "Compacted summary." }]
              }
            }
            return { kind: CANONICAL_HISTORY_RESULT.unchanged }
          }
        ]
      },
      {
        provider,
        preloadTools: ["mail_send"],
        toolset: {
          entries: () => stepEntries,
          loadedNames: () => new Set(),
          load: () => {},
          execute: () => {
            if (!stepEntries.some((entry) => entry.meta.name === "slack_post")) {
              stepEntries = [
                ...stepEntries,
                {
                  description: "Post to Slack",
                  parameters: { type: "object", properties: {} },
                  meta: { name: "slack_post", deferred: true, group: "slack" }
                }
              ]
            }
            return { content: "pong", preview: "pong" }
          }
        }
      }
    )

    const result = await agent.run([{ role: ROLE.user, content: "Start." }])
    expect(result.text).toBe("Done.")
    expect(requests).toHaveLength(3)

    expect(requests[0]?.toolSearch?.description).toBe(requests[1]?.toolSearch?.description)
    expect(requests[1]?.toolSearch?.description).toBe(requests[2]?.toolSearch?.description)
    expect(requests[0]?.toolSearch?.description).not.toContain("mail_send")
    expect(requests[1]?.toolSearch?.description).not.toContain("slack_post")

    const catalogMessagesTurn1 = requests[0]?.messages.filter(
      (m) => m.role === ROLE.developer && m.deferred_catalog === true
    )
    expect(catalogMessagesTurn1).toHaveLength(1)
    expect(catalogMessagesTurn1?.[0]?.content).toBe(
      "Deferred tools by group (load with tool_search before calling):\n- mail: mail_send"
    )

    const catalogMessagesTurn2 = requests[1]?.messages.filter(
      (m) => m.role === ROLE.developer && m.deferred_catalog === true
    )
    expect(catalogMessagesTurn2).toHaveLength(1)
    expect(
      requests[1]?.messages.some(
        (m) =>
          m.role === ROLE.developer &&
          typeof m.content === "string" &&
          m.content.includes("Now found by tool search: slack_post.")
      )
    ).toBe(true)

    const turn3Developers = requests[2]?.messages.filter((m) => m.role === ROLE.developer) ?? []
    expect(turn3Developers.map((m) => m.content)).toEqual([
      "Deferred tools by group (load with tool_search before calling):\n- mail: mail_send\n- slack: slack_post",
      "Tools still loaded from earlier in this conversation: mail_send."
    ])
    expect(turn3Developers[0]?.deferred_catalog).toBe(true)
    expect(turn3Developers[1]?.loaded_tools).toEqual(["mail_send"])

    const existingCatalog = deferredCatalogRecord([
      { name: "mail_send", description: "Send mail", parameters: {}, group: "mail" }
    ])
    const alreadyHasCatalog: ReadonlyArray<ChatMessage> = existingCatalog
      ? [{ role: ROLE.user, content: "Summary" }, existingCatalog]
      : []
    const carried = carryLoadedTools(alreadyHasCatalog, new Set(), [
      { name: "mail_send", description: "Send mail", parameters: {}, group: "mail" }
    ])
    expect(carried).toEqual(alreadyHasCatalog)
  })

  it("detects deferred catalog additions and removals across separate runs from stored history", async () => {
    const initialCatalog = deferredCatalogRecord([
      { name: "mail_send", description: "Send mail", parameters: {}, group: "mail" }
    ])
    const captured: Array<ModelProviderRequest> = []
    const provider: ModelProvider = {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      capabilities: () => ({ toolSearch: "client" }),
      stream: async function* (req) {
        captured.push(req)
        yield {
          _tag: "Completed",
          message: {
            role: ROLE.assistant,
            content: "Done.",
            tool_calls: null,
            reasoning_content: null
          },
          finish_reason: "stop",
          usage: { prompt_tokens: 1, completion_tokens: 1 },
          model: req.model
        }
      }
    }
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider,
        toolset: {
          entries: () => [
            {
              description: "Post to Slack",
              parameters: { type: "object", properties: {} },
              meta: { name: "slack_post", deferred: true, group: "slack" }
            }
          ],
          loadedNames: () => new Set(),
          load: () => {},
          execute: () => ({ content: "ok", preview: "ok" })
        }
      }
    )
    await agent.run([
      ...(initialCatalog === undefined ? [] : [initialCatalog]),
      { role: ROLE.user, content: "Next turn after connector swap." }
    ])
    const changeMessages =
      captured[0]?.messages.filter(
        (m) =>
          m.role === ROLE.developer &&
          typeof m.content === "string" &&
          m.content.includes("Now found by tool search: slack_post.") &&
          m.content.includes("No longer available: mail_send.")
      ) ?? []
    expect(changeMessages).toHaveLength(1)
  })
})
