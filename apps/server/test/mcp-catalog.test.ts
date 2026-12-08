import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js"
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js"
import { describe, expect, it } from "vitest"

import { listMcpTools } from "../src/mcp/catalog.js"
import { closeMcpClient, connectMcpClient, makeMcpClient } from "../src/mcp/client.js"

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

  it("loads remote MCP tools with non-object outputSchema like GitHub MCP via makeMcpClient", async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
    serverTransport.onmessage = (message: JSONRPCMessage) => {
      if (!("method" in message) || !("id" in message)) return
      if (message.method === "initialize") {
        void serverTransport.send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "github-remote", version: "1.0.0" }
          }
        })
        return
      }
      if (message.method === "tools/list") {
        void serverTransport.send({
          jsonrpc: "2.0",
          id: message.id,
          result: {
            tools: [
              {
                name: "list_issues",
                description: "Returns a JSON array outputSchema.",
                inputSchema: {
                  properties: { repo: { type: "string" } },
                  required: ["repo"]
                },
                outputSchema: {
                  type: "array",
                  items: { type: "object" }
                }
              },
              {
                name: "get_me",
                description: "Returns a valid object outputSchema.",
                inputSchema: {
                  type: "object",
                  properties: {}
                },
                outputSchema: {
                  type: "object",
                  required: ["login"],
                  properties: { login: { type: "string" } }
                }
              }
            ]
          }
        })
      }
    }
    await serverTransport.start()
    const client = makeMcpClient()
    try {
      await connectMcpClient(
        client,
        clientTransport as unknown as Parameters<typeof connectMcpClient>[1],
        5_000
      )
      const tools = await listMcpTools(client, { serverName: "github", serverTitle: "GitHub" })
      expect(tools).toHaveLength(2)
      const listIssues = tools.find((tool) => tool.remoteName === "list_issues")
      const getMe = tools.find((tool) => tool.remoteName === "get_me")
      expect(listIssues?.validateOutput).toBeUndefined()
      expect(listIssues?.validate({ repo: "arden" }).valid).toBe(true)
      expect(listIssues?.validate({}).valid).toBe(false)
      expect(getMe?.validateOutput?.({ login: "octocat" }).valid).toBe(true)
      expect(getMe?.validateOutput?.({}).valid).toBe(false)
    } finally {
      await closeMcpClient({ client })
      await serverTransport.close()
    }
  })
})
