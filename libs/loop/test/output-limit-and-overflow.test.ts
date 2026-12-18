import { ROLE } from "@arden-hq/std/message-vocabulary"
import { describe, expect, it } from "vitest"

import {
  CANONICAL_HISTORY_RESULT,
  HISTORY_CHANGE_KIND,
  makeAgent,
  providerErrorCode,
  type CanonicalHistoryStep,
  type HistoryChange,
  type ModelProvider,
  type ModelProviderRequest,
  type ModelStreamItem,
  MODEL_PROVIDER_PROTOCOL
} from "../src/index.js"
import { makeChatCompletionsProvider } from "../src/providers/chat-completions/provider.js"
import { SemanticResponseError } from "../src/providers/kit/index.js"
import { makeOpenAiResponsesProvider } from "../src/providers/openai-responses/provider.js"
import { scriptedProvider } from "./kit.js"

const response = (content: string, finishReason: "stop" | "length" = "stop") => ({
  model: "test-model",
  _tag: "Completed" as const,
  message: {
    role: ROLE.assistant,
    content,
    tool_calls: [],
    reasoning_content: null
  },
  finish_reason: finishReason,
  usage: { prompt_tokens: 9, completion_tokens: 1 }
})

const emptyToolset = {
  entries: () => [],
  loadedNames: () => new Set<string>(),
  load: () => undefined,
  execute: () => ({ content: "", preview: "" })
}

const weatherToolset = {
  entries: () => [{ description: "weather", parameters: {}, meta: { name: "weather" } }],
  loadedNames: () => new Set<string>(),
  load: () => undefined,
  execute: () => ({ content: "ok", preview: "ok" })
}

const contents = (request: ModelProviderRequest | undefined) =>
  (request?.messages ?? []).map((message) => message.content)

const overflowingOnce = (): {
  readonly requests: Array<ModelProviderRequest>
  readonly shape: ModelProvider
} => {
  const requests: Array<ModelProviderRequest> = []
  return {
    requests,
    shape: {
      protocolVersion: MODEL_PROVIDER_PROTOCOL,
      stream: (request): ReadonlyArray<ModelStreamItem> => {
        requests.push(request)
        if (requests.length === 1)
          throw new SemanticResponseError("input exceeds the window", "context_length_exceeded")
        return [response("done")]
      }
    }
  }
}

describe("a reply cut off at the output limit", () => {
  it("continues the run with the partial reply kept and ends on the next full reply", async () => {
    const model = scriptedProvider([[response("part one", "length")], [response("part two")]])
    const agent = makeAgent(
      { model: "test-model" },
      { provider: model.shape, toolset: emptyToolset }
    )

    const result = await agent.run([{ role: ROLE.user, content: "write a lot" }])

    expect(result.stop_reason).toBe("end_turn")
    expect(result.text).toBe("part two")
    expect(model.requests).toHaveLength(2)
    expect(contents(model.requests[1])).toContain("part one")
  })

  it("stops with max_output_length after two continuations in a row", async () => {
    const model = scriptedProvider([
      [response("one", "length")],
      [response("two", "length")],
      [response("three", "length")]
    ])
    const agent = makeAgent(
      { model: "test-model" },
      { provider: model.shape, toolset: emptyToolset }
    )

    const result = await agent.run([{ role: ROLE.user, content: "write a lot" }])

    expect(result.stop_reason).toBe("max_output_length")
    expect(result.text).toBe("three")
    expect(model.requests).toHaveLength(3)
  })

  it("counts cut-offs in a row, so a full reply in between starts the count again", async () => {
    const toolReply = {
      ...response("checking"),
      message: {
        ...response("checking").message,
        tool_calls: [
          {
            id: "c1",
            type: "function" as const,
            function: { name: "weather", arguments: "{}" }
          }
        ]
      },
      finish_reason: "tool_calls" as const
    }
    const model = scriptedProvider([
      [response("a", "length")],
      [response("b", "length")],
      [toolReply],
      [response("c", "length")],
      [response("d", "length")],
      [response("fin")]
    ])
    const agent = makeAgent(
      { model: "test-model" },
      { provider: model.shape, toolset: weatherToolset }
    )

    const result = await agent.run([{ role: ROLE.user, content: "write a lot" }])

    expect(result.stop_reason).toBe("end_turn")
    expect(result.text).toBe("fin")
  })
})

describe("a request the provider refuses as too long", () => {
  it("is sent again once a canonical history step shortens the history in answer", async () => {
    const model = overflowingOnce()
    const changes: Array<HistoryChange["kind"]> = []
    const shorten: CanonicalHistoryStep = (context) => {
      if (context.contextOverflow !== true) return { kind: CANONICAL_HISTORY_RESULT.unchanged }
      return {
        kind: CANONICAL_HISTORY_RESULT.replace,
        messages: [{ role: ROLE.user, content: "summary of the long chat" }],
        overflowAnswered: true
      }
    }
    const agent = makeAgent(
      {
        model: "test-model",
        prepareCanonicalHistory: [shorten],
        projectModelRequest: [
          (request) => ({
            ...request,
            messages: [
              ...request.messages,
              { role: ROLE.developer, content: "ephemeral projection only" }
            ]
          })
        ]
      },
      {
        provider: model.shape,
        toolset: emptyToolset,
        hooks: {
          onResponse: (_response, _messages, change) => {
            changes.push(change.kind)
          }
        }
      }
    )

    const result = await agent.run([
      { role: ROLE.user, content: "a very long chat" },
      { role: ROLE.assistant, content: "a very long answer" },
      { role: ROLE.user, content: "go on" }
    ])

    expect(result.stop_reason).toBe("end_turn")
    expect(result.text).toBe("done")
    expect(model.requests).toHaveLength(2)
    const notice = model.requests[0]?.messages[0]
    expect(notice).toMatchObject({
      role: ROLE.system,
      content: expect.stringContaining("A slow tool call moves to the background")
    })
    expect(contents(model.requests[1])).toEqual([
      notice?.content,
      "summary of the long chat",
      "ephemeral projection only"
    ])
    expect(result.messages.map((message) => message.content)).toEqual([
      "summary of the long chat",
      "done"
    ])
    expect(changes).toEqual([HISTORY_CHANGE_KIND.replace])
  })

  it("commits Phase 1 appends without replacing history and keeps Phase 2 projections ephemeral", async () => {
    const model = scriptedProvider([
      [
        {
          ...response("checking"),
          message: {
            ...response("checking").message,
            tool_calls: [
              {
                id: "c1",
                type: "function" as const,
                function: { name: "weather", arguments: "{}" }
              }
            ]
          },
          finish_reason: "tool_calls" as const
        }
      ],
      [response("sunny")]
    ])
    const order: string[] = []
    const changes: Array<HistoryChange["kind"]> = []
    const checkpoints: Array<ReadonlyArray<string>> = []
    const agent = makeAgent(
      {
        model: "test-model",
        prepareCanonicalHistory: [
          (context) => {
            order.push(`p1-a:${context.step}`)
            return context.step === 0
              ? {
                  kind: CANONICAL_HISTORY_RESULT.append,
                  messages: [{ role: ROLE.developer, content: "canonical-a" }]
                }
              : { kind: CANONICAL_HISTORY_RESULT.unchanged }
          },
          (context) => {
            order.push(`p1-b:${context.step}:${context.messages.at(-1)?.content}`)
            return context.step === 1
              ? {
                  kind: CANONICAL_HISTORY_RESULT.append,
                  messages: [{ role: ROLE.developer, content: "canonical-b" }]
                }
              : { kind: CANONICAL_HISTORY_RESULT.unchanged }
          }
        ],
        projectModelRequest: [
          (request) => {
            order.push(`p2:${request.step}`)
            return {
              ...request,
              messages: [
                ...request.messages,
                { role: ROLE.developer, content: `ephemeral-${request.step}` }
              ]
            }
          }
        ]
      },
      {
        provider: model.shape,
        toolset: weatherToolset,
        hooks: {
          onResponse: (_response, messages, change) => {
            changes.push(change.kind)
            checkpoints.push(messages.map((m) => String(m.content ?? "")))
          },
          onStepFinish: (_step, _response, messages, change) => {
            changes.push(change.kind)
            checkpoints.push(messages.map((m) => String(m.content ?? "")))
          }
        }
      }
    )

    const result = await agent.run([{ role: ROLE.user, content: "weather?" }])

    expect(result.stop_reason).toBe("end_turn")
    expect(order).toEqual(["p1-a:0", "p1-b:0:canonical-a", "p2:0", "p1-a:1", "p1-b:1:ok", "p2:1"])
    expect(changes).toEqual([
      HISTORY_CHANGE_KIND.replace,
      HISTORY_CHANGE_KIND.append,
      HISTORY_CHANGE_KIND.append
    ])
    const nonSystemContents = (request: ModelProviderRequest | undefined) =>
      (request?.messages ?? [])
        .filter((message) => message.role !== ROLE.system)
        .map((message) => message.content)
    expect(nonSystemContents(model.requests[0])).toEqual(["weather?", "canonical-a", "ephemeral-0"])
    expect(nonSystemContents(model.requests[1])).toEqual([
      "weather?",
      "canonical-a",
      "checking",
      "ok",
      "canonical-b",
      "ephemeral-1"
    ])
    expect(result.messages.map((m) => m.content)).toEqual([
      "weather?",
      "canonical-a",
      "checking",
      "ok",
      "canonical-b",
      "sunny"
    ])
    for (const snapshot of checkpoints) {
      expect(snapshot.some((text) => text.startsWith("ephemeral-"))).toBe(false)
    }
  })

  it("fails the run with the refusal when no middleware shortens the history", async () => {
    const model = overflowingOnce()
    const agent = makeAgent(
      { model: "test-model" },
      { provider: model.shape, toolset: emptyToolset }
    )

    const failure = await agent.run([{ role: ROLE.user, content: "a very long chat" }]).then(
      () => undefined,
      (cause: unknown) => cause
    )

    expect(providerErrorCode(failure)).toBe("context_length_exceeded")
    expect(model.requests).toHaveLength(1)
  })
})

describe("a call the output limit cut off after it was announced", () => {
  const toolInputs = async (provider: ModelProvider) => {
    const resets: Array<unknown> = []
    const started: Array<string> = []
    const settled = new Set<string>()
    const stream = makeAgent(
      { model: "test-model", maxIterations: 2 },
      { provider, toolset: weatherToolset }
    ).stream([{ role: ROLE.user, content: "Weather?" }])
    let text: string | undefined
    for await (const event of stream) {
      if (!("_tag" in event)) {
        text = event.text
        continue
      }
      if (event._tag === "ToolInputStarted") started.push(event.tool_id)
      if (event._tag === "ToolInputEnded") settled.add(event.tool_id)
      if (event._tag === "ModelResponseReset") {
        resets.push({
          message_ids: event.message_ids,
          tool_call_ids: event.tool_call_ids
        })
        event.tool_call_ids.forEach((id) => settled.add(id))
      }
    }
    return {
      resets,
      unsettled: started.filter((id) => !settled.has(id)),
      text
    }
  }

  const sse = (events: ReadonlyArray<unknown>) =>
    new Response(
      events
        .map((event) => `data: ${typeof event === "string" ? event : JSON.stringify(event)}\n\n`)
        .join(""),
      {
        headers: { "content-type": "text/event-stream" }
      }
    )
  const chunk = (delta: unknown, finish: string | null = null) => ({
    model: "test-model",
    choices: [{ index: 0, delta, finish_reason: finish }]
  })
  const fetchOf =
    (answers: ReadonlyArray<Response>): typeof fetch =>
    async () => {
      const next = answers[calls++]
      if (next === undefined) throw new Error("unexpected request")
      return next
    }
  let calls = 0

  it("is retracted alone, the same way on the Chat Completions and Responses wires", async () => {
    calls = 0
    const chatCompletions = await toolInputs(
      makeChatCompletionsProvider({
        providerId: "llama.cpp",
        baseUrl: "http://127.0.0.1:1/v1",
        fetch: fetchOf([
          sse([
            chunk({
              tool_calls: [
                {
                  index: 0,
                  id: "whole",
                  function: { name: "weather", arguments: '{"c":1}' }
                }
              ]
            }),
            chunk({
              tool_calls: [{ index: 1, id: "cut", function: { name: "weather" } }]
            }),
            chunk({
              tool_calls: [{ index: 1, function: { arguments: '{"c' } }]
            }),
            chunk({
              tool_calls: [{ index: 2, id: "nameless", function: { arguments: "" } }]
            }),
            chunk({}, "length"),
            "[DONE]"
          ]),
          sse([chunk({ content: "Sunny." }), chunk({}, "stop"), "[DONE]"])
        ])
      })
    )
    calls = 0
    const whole = {
      id: "w",
      type: "function_call",
      call_id: "whole",
      name: "weather",
      arguments: '{"c":1}',
      status: "completed"
    }
    const cut = {
      ...whole,
      id: "p",
      call_id: "cut",
      arguments: "",
      status: "in_progress"
    }
    const responses = await toolInputs(
      makeOpenAiResponsesProvider({
        auth: { headers: async () => ({}) },
        fetch: fetchOf([
          sse([
            {
              type: "response.output_item.added",
              output_index: 0,
              item: { ...whole, arguments: "" }
            },
            { type: "response.output_item.done", output_index: 0, item: whole },
            { type: "response.output_item.added", output_index: 1, item: cut },
            {
              type: "response.function_call_arguments.delta",
              output_index: 1,
              delta: '{"c'
            },
            {
              type: "response.incomplete",
              response: {
                output: [whole, { ...cut, arguments: '{"c' }],
                incomplete_details: { reason: "max_output_tokens" }
              }
            }
          ]),
          sse([
            {
              type: "response.completed",
              response: {
                id: "r2",
                output: [
                  {
                    id: "m",
                    type: "message",
                    role: ROLE.assistant,
                    content: [{ type: "output_text", text: "Sunny." }]
                  }
                ]
              }
            }
          ])
        ])
      })
    )
    const expected = {
      resets: [{ message_ids: [], tool_call_ids: ["cut"] }],
      unsettled: [],
      text: "Sunny."
    }
    expect(chatCompletions).toEqual(expected)
    expect(responses).toEqual(expected)
  })
})
