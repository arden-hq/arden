import { describe, expect, it } from "vitest"

import { listMcpTools } from "../src/mcp/catalog.js"

const VERCEL_EMAIL_PATTERN =
  '^(([^<>()\\[\\]\\\\.,;:\\s@"]+(\\.[^<>()\\[\\]\\\\.,;:\\s@"]+)*)|(".+"))@((\\[[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}\\.[0-9]{1,3}])|(([a-zA-Z\\-0-9]+\\.)+[a-zA-Z]{2,}))$'

describe("listMcpTools schema validation resilience", () => {
  it("loads remote MCP tools whose JSON Schema pattern fails strict unicode /u compilation", async () => {
    const tools = await listMcpTools(
      {
        listTools: async () => ({
          tools: [
            {
              name: "invite_member",
              description: "Invite a team member by email.",
              inputSchema: {
                type: "object",
                required: ["email"],
                properties: {
                  email: {
                    type: "string",
                    pattern: VERCEL_EMAIL_PATTERN
                  },
                  slug: {
                    type: "string",
                    pattern: "^[a-z0-9-]+$"
                  }
                }
              }
            }
          ]
        })
      },
      { serverName: "vercel", serverTitle: "Vercel" }
    )

    expect(tools).toHaveLength(1)
    const [tool] = tools
    if (tool === undefined) throw new Error("expected one tool")
    expect(tool.validate({ email: "user@example.com", slug: "my-team" }).valid).toBe(true)
    expect(tool.validate({ slug: "my-team" }).valid).toBe(false)
    expect(tool.validate({ email: "user@example.com", slug: "INVALID SLUG" }).valid).toBe(false)
  })

  it("drops invalid unicode patternProperties keys while preserving valid ones", async () => {
    const tools = await listMcpTools(
      {
        listTools: async () => ({
          tools: [
            {
              name: "update_metadata",
              description: "Update metadata entries.",
              inputSchema: {
                type: "object",
                patternProperties: {
                  "[a-z]]": { type: "string" },
                  "^[a-z]+$": { type: "number" }
                }
              }
            }
          ]
        })
      },
      { serverName: "vercel", serverTitle: "Vercel" }
    )

    expect(tools).toHaveLength(1)
    const [tool] = tools
    if (tool === undefined) throw new Error("expected one tool")
    expect(tool.validate({ count: 3 }).valid).toBe(true)
    expect(tool.validate({ count: "not-a-number" }).valid).toBe(false)
  })

  it("never mutates literal value keywords such as const objects containing a pattern property", async () => {
    const tools = await listMcpTools(
      {
        listTools: async () => ({
          tools: [
            {
              name: "literal_const_tool",
              description: "Tool with object-valued const containing pattern.",
              inputSchema: {
                type: "object",
                required: ["email", "filter"],
                properties: {
                  email: {
                    type: "string",
                    pattern: VERCEL_EMAIL_PATTERN
                  },
                  filter: {
                    const: { pattern: "[a-z]]" }
                  }
                }
              }
            }
          ]
        })
      },
      { serverName: "vercel", serverTitle: "Vercel" }
    )

    expect(tools).toHaveLength(1)
    const [tool] = tools
    if (tool === undefined) throw new Error("expected one tool")
    expect(tool.validate({ email: "user@example.com", filter: { pattern: "[a-z]]" } }).valid).toBe(
      true
    )
    expect(tool.validate({ email: "user@example.com", filter: {} }).valid).toBe(false)
    expect(
      tool.validate({ email: "user@example.com", filter: { pattern: "different" } }).valid
    ).toBe(false)
  })
})
