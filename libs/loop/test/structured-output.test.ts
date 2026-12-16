import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import {
  StructuredOutputError,
  makeAgent,
  type AgentOutputOptions,
  type ModelProvider,
  type ModelProviderRequest,
  type Result,
  type StandardSchemaV1,
  type Toolset,
  MODEL_PROVIDER_PROTOCOL
} from "../src/index.js"
import { defined, isRecord, lastOf } from "./kit.js"

const response = (content: string) => ({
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
})

const emptyToolset: Toolset = {
  entries: () => [],
  loadedNames: () => new Set<string>(),
  load: () => undefined,
  execute: () => {
    throw new Error("no tools in this suite")
  }
}

const verdictSchema: StandardSchemaV1<unknown, { verdict: string }> = {
  "~standard": {
    version: 1,
    vendor: "hand-rolled",
    validate: (value) =>
      isRecord(value) && typeof value.verdict === "string"
        ? { value: { verdict: value.verdict } }
        : { issues: [{ message: "verdict must be a string", path: ["verdict"] }] }
  }
}

const output: AgentOutputOptions = {
  schema: verdictSchema,
  toJsonSchema: () => ({
    type: "object",
    properties: { verdict: { type: "string" } },
    required: ["verdict"]
  }),
  name: "verdict"
}

const scripted = (contents: ReadonlyArray<string>) => {
  const remaining = [...contents]
  const requests: ModelProviderRequest[] = []
  const provider: ModelProvider = {
    protocolVersion: MODEL_PROVIDER_PROTOCOL,
    capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
    stream: (request) => {
      requests.push(request)
      return [response(defined(remaining.shift(), "a scripted reply"))]
    }
  }
  return { provider, requests }
}

describe("structured output", () => {
  it("validates structured output on attempt 1", async () => {
    const script = scripted(['{"verdict":"ok"}'])
    const agent = makeAgent(
      { model: "test-model" },
      { provider: script.provider, toolset: emptyToolset }
    )
    const result = await agent.run([{ role: ROLE.user, content: "judge" }], { output })

    expect(result.object).toEqual({ verdict: "ok" })
    expect(script.requests).toHaveLength(1)
  })

  it("fails immediately on attempt 1 with StructuredOutputError when output is invalid", async () => {
    const script = scripted(['{"verdict":42}', '{"verdict":"never requested"}'])
    const agent = makeAgent(
      { model: "test-model" },
      { provider: script.provider, toolset: emptyToolset }
    )
    const failure = await agent.run([{ role: ROLE.user, content: "judge" }], { output }).then(
      () => null,
      (cause: unknown) => cause
    )

    if (!(failure instanceof StructuredOutputError))
      throw new Error("expected a StructuredOutputError")
    expect(failure._tag).toBe("StructuredOutputError")
    expect(failure.issues).toEqual([{ message: "verdict must be a string", path: ["verdict"] }])
    expect(script.requests).toHaveLength(1)
  })

  it("fails immediately on attempt 1 with StructuredOutputError when output is not JSON", async () => {
    const script = scripted(["not json at all"])
    const agent = makeAgent(
      { model: "test-model" },
      { provider: script.provider, toolset: emptyToolset }
    )
    const failure = await agent.run([{ role: ROLE.user, content: "judge" }], { output }).then(
      () => null,
      (cause: unknown) => cause
    )

    if (!(failure instanceof StructuredOutputError))
      throw new Error("expected a StructuredOutputError")
    expect(failure._tag).toBe("StructuredOutputError")
    expect(failure.issues[0]?.message).toContain("not valid JSON")
    expect(script.requests).toHaveLength(1)
  })
})

describe("final text check", () => {
  it("checks and parses only the explicit final text while preserving all provider output", async () => {
    const original = response('Checking.{"verdict":"ok"}')
    const output_parts = [
      { type: "text", phase: "commentary", text: "Checking." },
      { type: "text", phase: "final_answer", text: '{"verdict":' },
      { type: "text", phase: "final_answer", text: '"ok"}' }
    ] as const
    const checked: string[] = []
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          capabilities: () => ({ hostedTools: [], structuredOutput: "native" }),
          stream: () => [{ ...original, message: { ...original.message, output_parts } }]
        },
        toolset: emptyToolset,
        hooks: {
          checkFinalText: (text) => {
            checked.push(text)
            return undefined
          }
        }
      }
    )
    const result = await agent.run([{ role: ROLE.user, content: "judge" }], { output })
    expect(result.text).toBe('{"verdict":"ok"}')
    expect(checked).toEqual([result.text])
    expect(result.object).toEqual({ verdict: "ok" })
    expect(lastOf(result.messages)).toMatchObject({
      content: original.message.content,
      output_parts
    })
  })

  it.each(["stop", "length"] as const)(
    "uses the final fragment with a %s finish",
    async (finish_reason) => {
      const original = response("Progress.Answer.")
      const agent = makeAgent(
        { model: "test-model" },
        {
          provider: {
            protocolVersion: MODEL_PROVIDER_PROTOCOL,
            stream: () => [
              {
                _tag: "OutputItemReady",
                message: {
                  ...response("Progress.").message,
                  output_parts: [{ type: "text", text: "Progress.", phase: "commentary" }]
                }
              },
              {
                _tag: "OutputItemReady",
                message: {
                  ...response("Answer.").message,
                  output_parts: [{ type: "text", text: "Answer.", phase: "final_answer" }]
                }
              },
              { ...original, finish_reason }
            ]
          },
          toolset: emptyToolset
        }
      )
      const result = await agent.run([{ role: ROLE.user, content: "test" }])
      expect(result.text).toBe("Answer.")
      expect(result.messages.slice(-2).map((message) => message.content)).toEqual([
        "Progress.",
        "Answer."
      ])
    }
  )

  it("preserves ordinary provider text when no final phase was specified", async () => {
    const original = response("Only text.")
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider: {
          protocolVersion: MODEL_PROVIDER_PROTOCOL,
          stream: () => [
            {
              ...original,
              message: {
                ...original.message,
                output_parts: [{ type: "text", phase: "commentary", text: "Only text." }]
              }
            }
          ]
        },
        toolset: emptyToolset
      }
    )
    const result = await agent.run([{ role: ROLE.user, content: "test" }])
    expect(result.text).toBe("Only text.")
  })

  it("corrects the final answer once, then keeps the second answer even if it still fails", async () => {
    const script = scripted(["first answer", "second answer", "never requested"])
    const checked: string[] = []
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider: script.provider,
        toolset: emptyToolset,
        hooks: {
          checkFinalText: (text) => {
            checked.push(text)
            return "Line 3: fix the block."
          }
        }
      }
    )
    const superseded: Array<{ messageIds: ReadonlyArray<string>; correctionId: string }> = []
    let result: Result | undefined
    for await (const event of agent.stream([{ role: ROLE.user, content: "answer" }])) {
      if (!("_tag" in event)) result = event
      else if (event._tag === "FinalTextSuperseded")
        superseded.push({
          messageIds: event.message_ids,
          correctionId: event.correction_message_id
        })
    }
    const final = defined(result, "a terminal result")

    expect(final.text).toBe("second answer")
    expect(checked).toEqual(["first answer"])
    expect(script.requests).toHaveLength(2)
    const correction = lastOf(defined(script.requests[1], "a correction request").messages)
    expect(correction).toMatchObject({ role: ROLE.interaction, content: "Line 3: fix the block." })
    const firstAnswer = defined(
      final.messages.find(
        (message) => message.role === ROLE.assistant && message.content === "first answer"
      ),
      "the rejected answer"
    )
    expect(superseded).toEqual([
      { messageIds: [firstAnswer.message_id], correctionId: correction.message_id }
    ])
    expect(final.messages.find((message) => message.role === ROLE.interaction)).toMatchObject({
      message_id: correction.message_id,
      from: { source: "harness", id: "final_text_check" },
      rejected_message_ids: [firstAnswer.message_id]
    })
  })

  it("checks an empty final answer so a blank turn can recover once", async () => {
    const script = scripted(["", "recovered answer"])
    const checked: string[] = []
    const agent = makeAgent(
      { model: "test-model" },
      {
        provider: script.provider,
        toolset: emptyToolset,
        hooks: {
          checkFinalText: (text) => {
            checked.push(text)
            return text.length === 0 ? "Write a visible final reply." : undefined
          }
        }
      }
    )
    let result: Result | undefined
    for await (const event of agent.stream([{ role: ROLE.user, content: "answer" }])) {
      if (!("_tag" in event)) result = event
    }
    const final = defined(result, "a terminal result")

    expect(final.text).toBe("recovered answer")
    expect(checked).toEqual([""])
    expect(script.requests).toHaveLength(2)
  })
})
