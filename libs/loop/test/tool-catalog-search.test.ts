import { describe, expect, it } from "vitest"

import { searchToolCatalog, type ToolSearchCatalogEntry } from "../src/index.js"

describe("searchToolCatalog", () => {
  it("ranks with BM25, splits camelCase, honours select: and clamps the limit", () => {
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
