import { ROLE } from "@arden-hq/std/message-vocabulary"
import { expect, it } from "vitest"
import { makeAgent } from "../src/index.js"

import { makeOpenAiResponsesProvider } from "../src/providers/openai-responses/provider.js"
import { collect, deferred, recordOf, recordsOf } from "./kit.js"
import {
  baseRequest,
  makeTransport,
  simpleCompleted,
  sseResponse,
  staticAuth,
  type StreamControl
} from "./openai-responses-kit.js"

it("dispatches completed SSE calls before response.completed and replays fragment state exactly once", async () => {
  const started = deferred(),
    control = deferred<StreamControl>()
  const reasoning = {
    id: "reasoning-ready",
    type: "reasoning",
    summary: [],
    encrypted_content: "opaque-reasoning"
  }
  const fn = {
    id: "fn-ready",
    type: "function_call",
    call_id: "ready-call",
    name: "weather",
    arguments: "{}",
    status: "completed"
  }
  const transport = makeTransport([
    () =>
      sseResponse((stream) => {
        stream.send({
          type: "response.output_item.done",
          output_index: 0,
          item: reasoning
        })
        stream.send({
          type: "response.output_item.done",
          output_index: 1,
          item: fn
        })
        control.resolve(stream)
      }),
    () =>
      sseResponse((stream) => {
        stream.send({ type: "response.completed", response: simpleCompleted })
        stream.end()
      })
  ])
  const provider = makeOpenAiResponsesProvider({
    auth: staticAuth,
    fetch: transport.fetchImpl
  })
  let executions = 0
  const agent = makeAgent(
    { model: "gpt-5.4" },
    {
      provider,
      toolset: {
        entries: () => [{ description: "weather", parameters: {}, meta: { name: "weather" } }],
        loadedNames: () => new Set(),
        load: () => {},
        execute: () => {
          executions++
          started.resolve()
          return { content: "sunny", preview: "sunny" }
        }
      }
    }
  )
  const running = agent.run([{ role: ROLE.user, content: "weather" }])
  await started.promise
  expect(executions).toBe(1)
  const stream = await control.promise
  stream.send({
    type: "response.completed",
    response: { id: "ready-response", output: [reasoning, fn] }
  })
  stream.end()
  expect((await running).text).toBe("Recovered.")
  const input = recordsOf(recordOf(transport.requests[1]?.body).input)
  expect(input.filter((item) => item.type === "function_call").map((item) => item.call_id)).toEqual(
    ["ready-call"]
  )
  expect(
    input.filter((item) => item.type === "function_call_output").map((item) => item.call_id)
  ).toEqual(["ready-call"])
  expect(input.filter((item) => item.type === "reasoning")).toEqual([
    expect.objectContaining(reasoning)
  ])
  expect(executions).toBe(1)
})

it.each([false, true, undefined])(
  "settles empty Responses completions with end_turn=%s",
  async (endTurn) => {
    const transport = makeTransport([
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.completed",
            response: {
              id: "empty",
              status: "completed",
              output: [],
              ...(endTurn === undefined ? {} : { end_turn: endTurn })
            }
          })
          control.end()
        }),
      () =>
        sseResponse((control) => {
          control.send({
            type: "response.completed",
            response: simpleCompleted
          })
          control.end()
        })
    ])
    const result = await makeAgent(
      { model: "gpt-5.4" },
      {
        provider: makeOpenAiResponsesProvider({
          auth: staticAuth,
          fetch: transport.fetchImpl
        }),
        toolset: {
          entries: () => [],
          loadedNames: () => new Set(),
          load: () => {},
          execute: () => {
            throw new Error("Unexpected tool")
          }
        }
      }
    ).run([{ role: ROLE.user, content: "Continue" }])
    expect({
      text: result.text,
      stop: result.stop_reason,
      requests: transport.requests.length
    }).toEqual({
      text: endTurn === false ? "Recovered." : "",
      stop: "end_turn",
      requests: endTurn === false ? 2 : 1
    })
  }
)

it("synthesizes a non-empty id when web_search_call omits or empties id and rejects empty function call_id", async () => {
  const provider = makeOpenAiResponsesProvider({
    auth: staticAuth,
    fetch: async () =>
      sseResponse((control) => {
        control.send({
          type: "response.completed",
          response: {
            id: "resp-ws-empty-id",
            status: "completed",
            output: [
              {
                id: "",
                type: "web_search_call",
                status: "completed",
                action: { type: "search", query: "halo" }
              }
            ],
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 0, cache_write_tokens: 0 },
              output_tokens: 2
            }
          }
        })
        control.end()
      })
  })
  const items = await collect(provider.stream(baseRequest))
  const completed = items.find((item) => item._tag === "Completed")
  expect(completed?.message.output_parts).toEqual([
    {
      type: "tool_call",
      tool_call_id: expect.stringMatching(/^.+$/u),
      execution: "provider"
    }
  ])

  const emptyCallId = makeOpenAiResponsesProvider({
    auth: staticAuth,
    fetch: async () =>
      sseResponse((control) => {
        control.send({
          type: "response.completed",
          response: {
            id: "resp-fn-empty-call-id",
            status: "completed",
            output: [
              {
                type: "function_call",
                call_id: "",
                name: "lookup",
                arguments: "{}",
                status: "completed"
              }
            ]
          }
        })
        control.end()
      })
  })
  await expect(collect(emptyCallId.stream(baseRequest))).rejects.toThrow(
    /unsupported output item: function_call/u
  )
})
