import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import {
  INVALID_ARGUMENTS_OUTCOME,
  createTool,
  createToolset,
  makeAgent,
  type StandardSchemaV1,
  type ToolCallRequest,
  type ToolEntry,
  type ToolResult,
  type Toolset
} from "../src/index.js"
import { scriptedProvider } from "./kit.js"

const response = (
  options: {
    content?: string | null
    finishReason?: "stop" | "tool_calls"
    toolCalls?: ReadonlyArray<{ id: string; name: string; arguments?: string }>
    completionTokens?: number
  } = {}
) => ({
  model: "test-model",
  _tag: "Completed" as const,
  message: {
    role: ROLE.assistant,
    content: options.content ?? null,
    tool_calls: (options.toolCalls ?? []).map((call) => ({
      id: call.id,
      type: "function" as const,
      function: { name: call.name, arguments: call.arguments ?? "{}" }
    })),
    reasoning_content: null
  },
  finish_reason: options.finishReason ?? ("stop" as const),
  usage: { prompt_tokens: 1, completion_tokens: options.completionTokens ?? 1 }
})

const tool = (name: string): ToolEntry => ({
  description: name,
  parameters: { type: "object", properties: {} },
  meta: { name, host: { display_name: name } }
})

const toolset = (
  entries: ReadonlyArray<ToolEntry>,
  behavior: (request: ToolCallRequest) => ToolResult | Promise<ToolResult>
) => {
  const calls: ToolCallRequest[] = []
  const shape: Toolset = {
    entries: () => entries,
    loadedNames: () => new Set<string>(),
    load: () => undefined,
    execute: (request) => {
      calls.push(request)
      return behavior(request)
    }
  }
  return { shape, calls }
}

describe("limits and tool argument validation", () => {
  it("stops when maxToolCalls is reached", async () => {
    const model = scriptedProvider([
      [
        response({
          finishReason: "tool_calls",
          toolCalls: [{ id: "t1", name: "evidence" }]
        })
      ]
    ])
    const tools = toolset([tool("evidence")], () => ({
      content: "child evidence",
      preview: "evidence"
    }))
    const agent = makeAgent(
      { model: "test-model", maxToolCalls: 1 },
      { provider: model.shape, toolset: tools.shape }
    )
    const final = await agent.run([{ role: ROLE.user, content: "use evidence" }])
    expect(final.stop_reason).toBe("max_tool_calls")
    expect(tools.calls).toHaveLength(1)
  })

  it("rejects null for non-nullable optional tool parameters without stripping", async () => {
    const schema: StandardSchemaV1<unknown, { readonly note?: string }> = {
      "~standard": {
        version: 1,
        vendor: "test",
        validate: (value) => {
          if (typeof value !== "object" || value === null || Array.isArray(value))
            return { issues: [{ message: "Expected object" }] }
          const note = "note" in value ? value.note : undefined
          if (note !== undefined && typeof note !== "string")
            return { issues: [{ path: ["note"], message: "Expected string" }] }
          return { value: note === undefined ? {} : { note } }
        }
      }
    }
    let executed = false
    const write = createTool({
      name: "write_note",
      description: "Write a note",
      parameters: schema,
      metadata: {},
      execute: async () => {
        executed = true
        return "saved"
      }
    })
    const tools = createToolset([write], {
      toJsonSchema: () => ({ type: "object", properties: { note: { type: "string" } } })
    })(undefined)
    const result = await tools.execute({
      name: "write_note",
      args: { note: null },
      toolCallId: "c1",
      signal: new AbortController().signal,
      messages: []
    })
    expect(executed).toBe(false)
    expect(result.is_error).toBe(true)
    expect(result.data).toEqual({ outcome: INVALID_ARGUMENTS_OUTCOME })
    expect(result.content).toContain("note: Expected string")
  })

  it("reports malformed JSON tool arguments directly", async () => {
    const model = scriptedProvider([
      [
        response({
          finishReason: "tool_calls",
          toolCalls: [{ id: "bad-json", name: "evidence", arguments: "{broken" }]
        })
      ],
      [response({ content: "fixed" })]
    ])
    const tools = toolset([tool("evidence")], () => ({ content: "ok", preview: "ok" }))
    const agent = makeAgent(
      { model: "test-model" },
      { provider: model.shape, toolset: tools.shape }
    )
    const result = await agent.run([{ role: ROLE.user, content: "go" }])
    expect(result.stop_reason).toBe("end_turn")
    expect(tools.calls).toHaveLength(0)
    const toolMsg = result.messages.find((m) => m.role === ROLE.tool)
    expect(toolMsg?.content).toMatch(/^Invalid JSON arguments: /)
  })
})
