import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"
import {
  createTool,
  createToolset,
  makeAgent,
  type AgentEvent,
  type ModelProviderRequest,
  type StandardSchemaV1,
  type ToolEntry,
  type Toolset
} from "../src/index.js"
import { scriptedProvider } from "./kit.js"

const passSchema: StandardSchemaV1<Record<string, unknown>> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "object" && value !== null && !Array.isArray(value)
        ? { value: value as Record<string, unknown> }
        : { issues: [{ message: "expected object" }] }
  }
}

const toJsonSchema = () => ({ type: "object", properties: {} })

const toolCallTurn = (
  calls: ReadonlyArray<{ id: string; name: string; args?: object }>,
  content: string | null = null
) => [
  {
    model: "test-model",
    _tag: "Completed" as const,
    message: {
      role: ROLE.assistant,
      content,
      tool_calls: calls.map((call) => ({
        id: call.id,
        type: "function" as const,
        function: {
          name: call.name,
          arguments: JSON.stringify(call.args ?? {})
        }
      })),
      reasoning_content: null
    },
    finish_reason: "tool_calls" as const,
    usage: { prompt_tokens: 1, completion_tokens: 1 }
  }
]

const textTurn = (content: string) => [
  {
    model: "test-model",
    _tag: "Completed" as const,
    message: {
      role: ROLE.assistant,
      content,
      tool_calls: null,
      reasoning_content: null
    },
    finish_reason: "stop" as const,
    usage: { prompt_tokens: 1, completion_tokens: 1 }
  }
]

const silentTool = (executed: Array<string>) =>
  createTool({
    name: "no_reply",
    description: "End silently.",
    parameters: passSchema,
    metadata: { ends_turn: true, ends_turn_text: "none" },
    execute: async (_args, context) => {
      executed.push(context.toolCallId)
      return { result: "No reply sent.", preview: "No reply" }
    }
  })

const verdictSchema: StandardSchemaV1<unknown, { verdict: string }> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof value === "object" &&
      value !== null &&
      "verdict" in value &&
      typeof value.verdict === "string"
        ? { value: { verdict: value.verdict } }
        : { issues: [{ message: "verdict must be a string" }] }
  }
}

const nativeOutput = () => ({
  hostedTools: [],
  structuredOutput: "native" as const
})

const output = {
  schema: verdictSchema,
  toJsonSchema: () => ({ type: "object" })
}

const toolResults = (request: ModelProviderRequest | undefined): ReadonlyArray<string> =>
  (request?.messages ?? []).flatMap((message) =>
    message.role === ROLE.tool && typeof message.content === "string" ? [message.content] : []
  )

describe("ends_turn_text", () => {
  it("L1: ends_turn_text none finishes silently without checkFinalText or FinalTextSuperseded", async () => {
    const silent = createTool({
      name: "no_reply",
      description: "End silently.",
      parameters: passSchema,
      metadata: { ends_turn: true, ends_turn_text: "none" },
      execute: async () => ({ result: "No reply sent.", preview: "No reply" })
    })
    const model = scriptedProvider([toolCallTurn([{ id: "c1", name: "no_reply" }])])
    const factory = createToolset([silent], { toJsonSchema })
    let checkCalls = 0
    const events: Array<AgentEvent> = []
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider: model.shape,
        toolset: factory(),
        hooks: {
          checkFinalText: () => {
            checkCalls += 1
            return "You must reply."
          }
        }
      }
    )
    let result
    for await (const item of agent.stream([{ role: ROLE.user, content: "ok thanks" }])) {
      if ("_tag" in item) events.push(item)
      else result = item
    }
    expect(result?.stop_reason).toBe("end_turn")
    expect(result?.text).toBe("")
    expect(model.requests).toHaveLength(1)
    expect(checkCalls).toBe(0)
    expect(events.some((event) => event._tag === "FinalTextSuperseded")).toBe(false)
  })

  it("L2: supports conditional ends_turn with ends_turn_text none and recovered pending calls", async () => {
    const conditional = createTool({
      name: "finish_or_continue",
      description: "Conditionally end silently.",
      parameters: passSchema,
      metadata: {
        ends_turn: { argument: "mode", equals: "silent" },
        ends_turn_text: "none"
      },
      execute: async () => ({ result: "Done silently.", preview: "Silent" })
    })
    const factory = createToolset([conditional], { toJsonSchema })

    const model = scriptedProvider([
      toolCallTurn([{ id: "c1", name: "finish_or_continue", args: { mode: "silent" } }])
    ])
    const agent = makeAgent({ model: "test-model" }, { provider: model.shape, toolset: factory() })
    const direct = await agent.run([{ role: ROLE.user, content: "ok" }])
    expect(direct.stop_reason).toBe("end_turn")
    expect(direct.text).toBe("")
    expect(model.requests).toHaveLength(1)

    const recoveryModel = scriptedProvider([])
    const recoveryAgent = makeAgent(
      { model: "test-model" },
      {
        provider: recoveryModel.shape,
        toolset: factory(),
        hooks: {
          recoverToolCalls: () =>
            new Map([
              [
                "rec1",
                {
                  content: "Recovered silent result.",
                  preview: "Silent",
                  is_error: false,
                  retryable: false
                }
              ]
            ])
        }
      }
    )
    const recovered = await recoveryAgent.run([
      { role: ROLE.user, content: "ok" },
      {
        role: ROLE.assistant,
        content: null,
        tool_calls: [
          {
            id: "rec1",
            type: "function",
            function: {
              name: "finish_or_continue",
              arguments: JSON.stringify({ mode: "silent" })
            }
          }
        ]
      }
    ])
    expect(recovered.stop_reason).toBe("end_turn")
    expect(recovered.text).toBe("")
    expect(recoveryModel.requests).toHaveLength(0)
  })

  it("L3: createTool throws when ends_turn_text is set without ends_turn", () => {
    expect(() =>
      createTool({
        name: "bad_tool",
        description: "Invalid.",
        parameters: passSchema,
        metadata: { ends_turn_text: "none" },
        execute: async () => "ok"
      })
    ).toThrow(TypeError)
  })

  it("L4: default turn-ending tool keeps returning its result text", async () => {
    const entry: ToolEntry = {
      description: "Report result.",
      parameters: { type: "object", properties: {} },
      meta: { name: "report_back", ends_turn: true }
    }
    const shape: Toolset = {
      entries: () => [entry],
      loadedNames: () => new Set<string>(),
      load: () => undefined,
      execute: () => ({ content: "Final report text", preview: "Report" })
    }
    const model = scriptedProvider([toolCallTurn([{ id: "r1", name: "report_back" }])])
    const agent = makeAgent({ model: "test-model" }, { provider: model.shape, toolset: shape })
    const final = await agent.run([{ role: ROLE.user, content: "report" }])
    expect(final.stop_reason).toBe("end_turn")
    expect(final.text).toBe("Final report text")
    expect(model.requests).toHaveLength(1)
  })

  it("L5: refuses a silent turn end when the request needs structured output", async () => {
    const executed: Array<string> = []
    const model = scriptedProvider(
      [toolCallTurn([{ id: "c1", name: "no_reply" }]), textTurn('{"verdict":"ok"}')],
      nativeOutput
    )
    const factory = createToolset([silentTool(executed)], { toJsonSchema })
    const agent = makeAgent({ model: "test-model" }, { provider: model.shape, toolset: factory() })
    const result = await agent.run([{ role: ROLE.user, content: "judge" }], {
      output
    })
    expect(executed).toEqual([])
    expect(result.stop_reason).toBe("end_turn")
    expect(result.object).toEqual({ verdict: "ok" })
    expect(model.requests).toHaveLength(2)
    expect(toolResults(model.requests[1])).toEqual([
      expect.stringContaining("needs a structured reply")
    ])
  })

  it("L6: refuses a recovered silent call when the request needs structured output", async () => {
    const executed: Array<string> = []
    const model = scriptedProvider([textTurn('{"verdict":"ok"}')], nativeOutput)
    const factory = createToolset([silentTool(executed)], { toJsonSchema })
    const agent = makeAgent({ model: "test-model" }, { provider: model.shape, toolset: factory() })
    const result = await agent.run(
      [
        { role: ROLE.user, content: "judge" },
        {
          role: ROLE.assistant,
          content: null,
          tool_calls: [
            {
              id: "rec1",
              type: "function",
              function: { name: "no_reply", arguments: "{}" }
            }
          ]
        }
      ],
      { output }
    )
    expect(executed).toEqual([])
    expect(result.object).toEqual({ verdict: "ok" })
    expect(model.requests).toHaveLength(1)
    expect(toolResults(model.requests[0])).toEqual([
      expect.stringContaining("needs a structured reply")
    ])
  })

  it("L7: refuses a silent turn end sent alongside visible text", async () => {
    const executed: Array<string> = []
    const model = scriptedProvider([
      toolCallTurn([{ id: "c1", name: "no_reply" }], "Sounds good!"),
      textTurn("Sounds good!")
    ])
    const factory = createToolset([silentTool(executed)], { toJsonSchema })
    const agent = makeAgent({ model: "test-model" }, { provider: model.shape, toolset: factory() })
    const result = await agent.run([{ role: ROLE.user, content: "ok thanks" }])
    expect(executed).toEqual([])
    expect(result.stop_reason).toBe("end_turn")
    expect(result.text).toBe("Sounds good!")
    expect(toolResults(model.requests[1])).toEqual([
      expect.stringContaining("already has visible text")
    ])
  })

  it("L8: refuses a recovered silent call whose step had visible text", async () => {
    const executed: Array<string> = []
    const model = scriptedProvider([textTurn("Done.")])
    const factory = createToolset([silentTool(executed)], { toJsonSchema })
    const agent = makeAgent({ model: "test-model" }, { provider: model.shape, toolset: factory() })
    const result = await agent.run([
      { role: ROLE.user, content: "ok" },
      {
        role: ROLE.assistant,
        content: "Done.",
        tool_calls: [
          {
            id: "rec1",
            type: "function",
            function: { name: "no_reply", arguments: "{}" }
          }
        ]
      }
    ])
    expect(executed).toEqual([])
    expect(result.text).toBe("Done.")
    expect(toolResults(model.requests[0])).toEqual([
      expect.stringContaining("already has visible text")
    ])
  })
})
