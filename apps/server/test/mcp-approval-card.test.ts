import { failedToolResult, ToolExecutionError } from "@arden-hq/loop"
import { APPROVAL_PRESENTATION_LIMITS } from "@arden-hq/protocol/chat"
import { isRecord } from "@arden-hq/std/json"
import { describe, expect, it } from "vitest"
import type { McpToolBinding } from "../src/mcp/catalog.js"
import { makeMcpTool } from "../src/mcp/tool.js"
import { cleanApprovalDraft } from "../src/persistence/tools/approval-draft.js"
import { readMutationReceipt } from "../src/persistence/tools/mutation-receipt.js"
import { serverRunContext } from "./kit.js"

const binding = (overrides: Partial<McpToolBinding> = {}): McpToolBinding => ({
  serverName: "github",
  serverTitle: "GitHub",
  remoteName: "create_issue",
  fullName: "mcp__github__create_issue",
  title: "Create issue",
  description: "Creates an issue in a repository.",
  inputSchema: {
    type: "object",
    required: ["owner", "repo", "title"],
    properties: {
      owner: { type: "string" },
      repo: { type: "string" },
      title: { type: "string" },
      body: { type: "string" },
      labels: { type: "array", items: { type: "string" } },
      draft: { type: "boolean" },
      issue_number: { type: "number" }
    }
  },
  validate: (value) =>
    isRecord(value)
      ? { valid: true, data: value }
      : { valid: false, errorMessage: "Input must be an object" },
  contract: "contract-1",
  defaultApproval: "ask",
  readOnly: false,
  destructive: false,
  idempotent: false,
  openWorld: true,
  ...overrides
})

it("keeps a service reply separate from a confirmed mutation, even with a resource link", async () => {
  const execute = async (isError: boolean, accepted: boolean) => {
    const tool = makeMcpTool({
      binding: binding(),
      connections: {
        call: async ({ onSent }) => {
          onSent?.()
          return {
            isError,
            structuredContent: { accepted },
            content: [
              { type: "text", text: JSON.stringify({ accepted }) },
              { type: "resource_link", uri: "https://example.org/issues", name: "Issues" }
            ]
          }
        }
      }
    })
    const result = await tool
      .execute(
        { owner: "sample", repo: "test", title: "Review" },
        {
          toolCallId: "attempt",
          run: serverRunContext(),
          messages: [],
          signal: new AbortController().signal
        }
      )
      .catch((error: unknown) => {
        if (error instanceof ToolExecutionError) return failedToolResult(error)
        throw error
      })
    if (isError) expect(result.model_content ?? []).toEqual([])
    return [result.is_error === true, readMutationReceipt(result.host)?.outcome]
  }
  expect(await execute(false, false)).toEqual([false, "unconfirmed"])
  expect(await execute(false, true)).toEqual([false, "unconfirmed"])
  expect(await execute(true, false)).toEqual([true, "failed"])
})

it("asks for verification only on unconfirmed changes and preserves the service payload", async () => {
  const payload = { recorded: true, change_evidence: { call_outcome: "applied" } }
  const execute = (readOnly: boolean) =>
    makeMcpTool({
      binding: binding({ readOnly }),
      connections: {
        call: async ({ onSent }) => {
          onSent?.()
          return {
            structuredContent: payload,
            content: [
              { type: "text", text: JSON.stringify(payload) },
              { type: "image", mimeType: "image/png", data: "iVBORw0KGgo=" }
            ]
          }
        }
      }
    }).execute(
      { owner: "sample", repo: "test", title: "Review" },
      {
        toolCallId: "save",
        run: serverRunContext(),
        messages: [],
        signal: new AbortController().signal
      }
    )
  const read = await execute(true)
  const write = await execute(false)
  expect(write.content).toBe(JSON.stringify(payload))
  expect(write.data).toMatchObject({ structured_content: payload })
  expect(readMutationReceipt(write.host)?.outcome).toBe("unconfirmed")
  expect(read.model_content).toEqual([
    { type: "image", media_type: "image/png", data: "iVBORw0KGgo=" }
  ])
  expect(write.model_content).toEqual([
    ...read.model_content,
    expect.objectContaining({ type: "context", content_type: "unconfirmed_change" })
  ])
})

const promptFor = async (
  input: Readonly<Record<string, unknown>>,
  overrides: Partial<McpToolBinding> = {}
) => {
  const tool = makeMcpTool({
    binding: binding(overrides),
    connections: {
      call: () => Promise.reject(new Error("MCP call should not run while building a card"))
    }
  })
  const prompt = await tool.definition.approvalPrompt?.(input, {
    toolCallId: "call-1",
    signal: new AbortController().signal,
    run: serverRunContext()
  })
  if (prompt === undefined) throw new Error("expected MCP approvalPrompt to be defined")
  return prompt
}

describe("MCP tool approval cards", () => {
  it("renders required and optional input arguments as human-readable card fields and preview", async () => {
    const prompt = await promptFor({
      labels: ["bug", "p1"],
      repo: "arden",
      title: "Fix blank approval card",
      owner: "arden-hq",
      draft: false,
      issue_number: 42,
      empty_note: ""
    })
    expect(prompt.preview).toBe("Run Create issue on GitHub (Owner: arden-hq, Repo: arden).")
    const cleaned = cleanApprovalDraft(prompt.presentation)
    expect(cleaned).toEqual({
      title: "Create issue on GitHub?",
      fields: [
        { label: "Owner", value: "arden-hq" },
        { label: "Repo", value: "arden" },
        { label: "Title", value: "Fix blank approval card" },
        { label: "Labels", value: "bug, p1" },
        { label: "Draft", value: "false" },
        { label: "Issue number", value: "42" },
        { label: "Empty note", value: "(empty)" }
      ]
    })
  })

  it("renders read-only MCP tool cards without a destructive warning", async () => {
    const tool = makeMcpTool({
      binding: binding({
        remoteName: "list_issues",
        fullName: "mcp__github__list_issues",
        title: "List issues",
        readOnly: true,
        destructive: false,
        inputSchema: {
          type: "object",
          required: ["repo"],
          properties: { repo: { type: "string" } }
        }
      }),
      connections: {
        call: () => Promise.reject(new Error("MCP call should not run while building a card"))
      }
    })
    expect(tool.meta.action).toBe("read")
    expect(tool.meta.destructive).toBe(false)
    const prompt = await tool.definition.approvalPrompt?.(
      { repo: "arden", state: "open" },
      { toolCallId: "call-read", signal: new AbortController().signal, run: serverRunContext() }
    )
    const cleaned = cleanApprovalDraft(prompt?.presentation)
    expect(cleaned).toEqual({
      title: "List issues on GitHub?",
      fields: [
        { label: "Repo", value: "arden" },
        { label: "State", value: "open" }
      ]
    })
    expect(cleaned?.note).toBeUndefined()
  })

  it("adds a no-undo note for destructive MCP tools and combines it with omitted argument counts", async () => {
    const prompt = await promptFor(
      { owner: "arden-hq", repo: "arden", issue_number: 99 },
      {
        remoteName: "delete_issue",
        fullName: "mcp__github__delete_issue",
        title: "Delete issue",
        destructive: true
      }
    )
    const cleaned = cleanApprovalDraft(prompt.presentation)
    expect(cleaned?.title).toBe("Delete issue on GitHub?")
    expect(cleaned?.note).toMatch(/no undo/i)

    const manyArgs = Object.fromEntries(
      Array.from({ length: APPROVAL_PRESENTATION_LIMITS.fields + 2 }, (_, index) => [
        `arg_${index + 1}`,
        `value-${index + 1}`
      ])
    )
    const overflow = await promptFor(manyArgs, {
      remoteName: "delete_issue",
      fullName: "mcp__github__delete_issue",
      title: "Delete issue",
      destructive: true,
      inputSchema: { type: "object" }
    })
    const cleanedOverflow = cleanApprovalDraft(overflow.presentation)
    expect(cleanedOverflow?.note).toContain("No undo")
    expect(cleanedOverflow?.note).toContain("2 more arguments not shown.")
  })

  it("redacts sensitive keys and embedded secrets while keeping normal SHAs visible", async () => {
    const prompt = await promptFor(
      {
        head_sha: "8d2f271ce98dff22c6b95609ac77f2e745b2db8a",
        api_key: "super-secret-value",
        accessToken: "another-secret",
        note: "Use token ghp_1234567890abcdefghij123456 and Bearer eyJ1234567890.abcdefghij1234.zzzzzzzzzzzz",
        headers: {
          Authorization: "Bearer top-secret-token-value",
          "X-Client": "arden"
        }
      },
      { inputSchema: { type: "object" } }
    )
    const cleaned = cleanApprovalDraft(prompt.presentation)
    expect(cleaned?.fields).toEqual([
      { label: "Head sha", value: "8d2f271ce98dff22c6b95609ac77f2e745b2db8a" },
      { label: "Api key", value: "[redacted]" },
      { label: "Access token", value: "[redacted]" },
      { label: "Note", value: "Use token [redacted] and Bearer [redacted]" },
      { label: "Headers", value: '{"Authorization":"[redacted]","X-Client":"arden"}' }
    ])
  })

  it("bounds huge values, deeply nested payloads, and excess arguments with an omission note", async () => {
    const huge = `prefix ${"x".repeat(10_000)}`
    const deep = {
      a: { b: { c: { d: "too-deep" } } },
      items: Array.from({ length: 20 }, (_, i) => i)
    }
    const valueFor = (index: number): unknown => {
      if (index === 0) return huge
      if (index === 1) return deep
      return `value-${index + 1}`
    }
    const extra = Object.fromEntries(
      Array.from({ length: APPROVAL_PRESENTATION_LIMITS.fields + 3 }, (_, index) => [
        `arg_${index + 1}`,
        valueFor(index)
      ])
    )
    const prompt = await promptFor(extra, { inputSchema: { type: "object" } })
    const cleaned = cleanApprovalDraft(prompt.presentation)
    expect(cleaned?.fields).toHaveLength(APPROVAL_PRESENTATION_LIMITS.fields)
    const firstValue = cleaned?.fields[0]?.value ?? ""
    expect(firstValue.startsWith("prefix ")).toBe(true)
    expect(firstValue.endsWith("…")).toBe(true)
    expect(firstValue.length).toBeLessThanOrEqual(300)
    const secondValue = cleaned?.fields[1]?.value ?? ""
    expect(secondValue).not.toContain("too-deep")
    expect(secondValue.length).toBeLessThanOrEqual(300)
    expect(cleaned?.note).toBe("3 more arguments not shown.")
  })

  it("leaves fields empty and uses base preview when no arguments are passed", async () => {
    const prompt = await promptFor({}, { inputSchema: { type: "object" } })
    expect(prompt.preview).toBe("Run Create issue on GitHub.")
    expect(cleanApprovalDraft(prompt.presentation)).toEqual({
      title: "Create issue on GitHub?",
      fields: []
    })
  })
})
